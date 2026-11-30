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

公开格式依据

- [OpenAI Codex rollout 源码](https://github.com/openai/codex/tree/main/codex-rs/rollout/src) 与 [事件协议](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs)。
- [OpenCode v2 session 规范](https://github.com/anomalyco/opencode/blob/dev/specs/v2/session.md)、[用量归一化](https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/session/session.ts) 与 [凭证共库说明](https://opencode.ai/docs/cli/providers/)。
- [DeepSeek Harness 会话事件定义](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/session/src/types.ts)。
- Antigravity 的 Protobuf 字段号由可审查的 [ccusage 格式研究](https://github.com/ccusage/ccusage/tree/9152729b924665c357e6edab5d83dd6f8c458a6b/rust/adapters/antigravity/src/parser) 与 [合并记录](https://github.com/ccusage/ccusage/pull/1544) 对照。该版本也用于核对 DSH、OpenCode 和 Codex 的格式差异，应用独立实现解析和计费。
- [SQLite WAL 并发与只读访问](https://www.sqlite.org/wal.html)。

数据源身份以 Harness 为命名空间。多个 Harness 的模型、时间或 Token 一致时各自保留。当前支持的四组格式没有能够证明跨 Harness 为同一次消费的统一身份。活动日志尾部不完整时延后读取。源删除后保留历史。重解析会在独立暂存库回放，再按相同记录身份与会话核对并替换可证明部分。

回填与用量入账独立。请求级指标依赖各请求自身的计时证据。来源诊断显示发现文件、已解析条目、用量入库和跳过原因。OpenCode 解析数基于有用量对象的助手与压缩消息，Antigravity 按可解析 Protobuf 条目，DeepSeek Harness 按已识别的会话事件。
