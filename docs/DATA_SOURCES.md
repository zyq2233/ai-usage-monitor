# 数据源契约

应用保留实际请求、轮次、会话差值和会话总量粒度。Token 以有符号 64 位 SQLite 整数入库，以十进制整数文本跨进程和导出。缓存读取与推理分别属于归一化输入和输出。归一化输入包含已证实的缓存输入子集，缓存写入参与计费的关系由来源和费率共同确定。没有证据的值及提供商保存为未知。

来源仅进入已知目录或用户显式配置根。SQLite 使用读模式和白名单列。会话、项目和来源定位以本地 HMAC 别名引用。不得读取凭证表或输出原始会话正文。

## 能力与验证

| 来源 | 发现与契约 | 用量与时间 |
| --- | --- | --- |
| Codex | CODEX_HOME 下的 sessions 与 archived_sessions，支持 JSONL 与 .zst、.zstd。也识别用户选定目录下的 codex exec JSON 流。 | 优先使用已确认归属的 response ID。累计记录保存观测区间，首次历史基线单列。缓存读取包含在输入，推理包含在输出。轮次耗时和首 Token 使用轮次事件，轮次输出 TPS 需要可配对的输出窗口和响应证据。 |
| OpenCode | OPENCODE_DB 或数据根的 opencode.db。识别 v2 session_v2、session_message，v1 session、message，以及旧版 storage/message JSON。 | 投影用量数值、标识、状态和起止时间。原记录的输入、读取、写入及可见输出、推理计入归一化输入输出。助手消息为轮次，紧凑记录按其来源标签区分。 |
| Antigravity | 已知 conversations 目录和用户配置根下的 SQLite。白名单读 gen_metadata 的 idx、data，steps 的 idx、metadata，再识别证实的 Protobuf 字段。 | 用量含独立输入、缓存读写和总输出。使用响应、提供商消息和消息身份去重。无可信别名的模型及厂商保留来源代码或未知。 |
| DeepSeek Harness | DSH_HOME 确认的 sessions 下，每会话选择最新世代 JSONL 或 Zstandard。识别会话头，保留稳定的会话与事件标识。 | 使用助手结算、失败流中最后一条用量、压缩摘要。排除分叉复制的历史区间，缓存桶独立。时间依据为事件时间。 |

## 扫描与诊断

- 自动识别 Codex 时只进入会话目录与归档目录。独立 JSONL 流需要显式指定目录。结构诊断会遵守来源的启用状态，禁用来源不会删除已有历史。
- OpenCode 可以添加数据目录或直接选择 SQLite 文件。同一条待完成消息在后续扫描中获得最终用量或结束时间后会更新原记录。
- DeepSeek Harness 分叉会话的历史边界可以在下一次增量读取时到达。已复制部分不重复计入，后续新结算正常入账。
- 无数据时请先核对来源、文件发现数、解析数与跳过原因。应用支持一种格式，不代表当前电脑上已有相应客户端或可用的计时字段。

## 公开格式依据

- [OpenAI Codex rollout 源码](https://github.com/openai/codex/tree/main/codex-rs/rollout/src) 与 [事件协议](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs)。
- [OpenCode v2 session 规范](https://github.com/anomalyco/opencode/blob/dev/specs/v2/session.md)、[用量归一化](https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/session/session.ts) 与 [凭证共库说明](https://opencode.ai/docs/cli/providers/)。
- [DeepSeek Harness 会话事件定义](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/session/src/types.ts)。
- Antigravity 的 Protobuf 字段号由可审查的 [ccusage 格式研究](https://github.com/ccusage/ccusage/tree/9152729b924665c357e6edab5d83dd6f8c458a6b/rust/adapters/antigravity/src/parser) 与 [合并记录](https://github.com/ccusage/ccusage/pull/1544) 对照。该版本也用于核对 DSH、OpenCode 和 Codex 的格式差异，应用独立实现解析和计费。
- [SQLite WAL 并发与只读访问](https://www.sqlite.org/wal.html)。

数据源身份以 Harness 为命名空间。多个 Harness 的模型、时间或 Token 一致时各自保留。当前支持的四组格式没有能够证明跨 Harness 为同一次消费的统一身份。活动日志尾部不完整时延后读取。源删除后保留历史。重解析会在独立暂存库回放，再按相同记录身份与会话核对并替换可证明部分。

回填与用量入账独立。请求级指标依赖各请求自身的计时证据。来源诊断显示发现文件、已解析条目、用量入库和跳过原因。解析与入库的计数含义不同。

- Codex 的解析条目包括响应级用量、带计数的累计快照和命令行轮次用量。被同一响应和快照覆盖的消费只入账一次。轮次耗时覆盖来自配对的轮次表。
- OpenCode 按含用量对象的助手与压缩消息计数，Antigravity 按可解析的 Protobuf 条目计数，DeepSeek Harness 按已识别的会话事件计数。
- 「部分可用」可能表示某些文件未读完、存在读取错误或有需要说明的计数差异。可在「设置 → 数据源与扫描」查看各来源的具体原因，在「数据诊断」核对累计事项。缺少分叉边界时，只有证据能明确归属的记录才进入相应会话。
- 重新扫描只新增或补全可识别的记录。清理过原始日志时，空账本从头扫描可能比原账本少，请保留原账本和备份。

## 2.3.0 历史补全与覆盖范围

- Antigravity 从步骤元数据恢复请求时间，同一响应在多个轨迹中出现时只计一次。升级后首次扫描重新读取仍存在的数据库。缺少时间证据的历史记录仍在全部历史中显示，不用文件修改时间猜测日期。
- OpenCode 按助手消息统计。会话汇总和可读消息不一致时提供差额诊断，不把差额追加成请求。DeepSeek Harness 会重新扫描可用的历史日志，原文件已删除时保留账本中的用量。
- Codex 的 custom 是日志中的自定义路由名。按模型匹配参考价，保留原始服务商与来源。仅在同一会话中有相符的历史累计证据时，从统计排除重叠的初始累计行，账本保留原记录。

## 历史重复项核对

2.4.0 为累计差值增加独立于行序号的身份。原始身份及删除抑制继续生效。首次升级并不代表旧日志都还存在。不要清库重扫。备份含路径、设置和付款记录，不能当成脱敏分享文件。

源码维护命令仅适用于第 7 版账本。关闭应用和 CLI 写入任务后，先在副本运行 node scripts/reconcile.mjs "账本路径"。无第二参数只读预览。只有同会话、同源文件、同字节位置、除主键外整行相同、原始事件及累计指纹唯一、旧键正好偏移一个序号的双行才可标记。无法验证的记录保持原状。

核对预览的条数和总量后，将本次 digest 作为第二参数。脚本先在账本旁 backups/reconcile 创建并检查新副本，再在事务中复验数据库、来源和差异摘要。任何不一致均停止。保留全部用量行，仅标记 covered_snapshot 并给保留行绑定稳定身份。完成后再次只读预览。恢复请使用「设置 → 备份与恢复」选择操作前备份，注意恢复会回到相应时间点。旧程序不认识新排除标记，降级前保留新旧两份备份。

OpenCode 在同口径总量恰好等于已知分项时推导缺项为零。证据不足时请求详情保留可读的非缓存输入和可见输出，不以它们替代完整计费量。DSH 检测后续继承边界，只有会话、事件序号及位置对应的旧行才标为 inherited_seed。Antigravity 有相同身份且用量一致的镜像可补全缺失模型与计时。未验证的协议和缺日期记录仍单列。
