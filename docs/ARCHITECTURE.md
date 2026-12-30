# 架构与维护

桌面和命令行共用一个 Node.js 核心。应用只读访问来源，持久化数据写入自己的 SQLite 账本。2.4.0 沿用第 7 版数据库结构。桌面实例按用户数据目录互斥，退出时等待工作线程完成队列并关闭数据库。异常退出的线程一分钟内最多自动重建两次，未决写入不重试。维护脚本与 CLI 应避免和桌面同时写入。

| 责任 | 入口 | 修改时应验证的行为 |
| --- | --- | --- |
| 桌面边界 | `desktop/main.cjs`、`desktop/preload.cjs` | 窗口启用 Chromium 沙箱与上下文隔离，渲染进程不能直接访问 Node.js。主进程处理 IPC 命令白名单、文件选择、联网开关和固定公开地址。 |
| 调度 | `core/worker.mjs`、`core/service.mjs`、`core/cli.mjs` | 桌面应用分离采集与查询，消息携带进度和取消状态。CLI 复用相同服务。版本号来自根目录的包清单。 |
| 数据源 | `core/discovery.mjs`、`core/files.mjs`、`core/scanner.mjs` 和四个来源适配器 | 验证首扫、重扫、追加、未写完的尾行、缺失来源、去重、分叉和延迟结算。测试样本集中在 `tests/fixtures.mjs`。 |
| 存储与查询 | `core/storage.mjs`、`core/model.mjs`、`core/query.mjs`、`core/time.mjs` | Token 用整数保存，跨进程传十进制文本。常规分组使用 SQL，遇到整数聚合溢出时逐行用大整数求和。性能页单独保留有计时字段的样本用于分位数，缺少字段的记录仍计入相应分母。 |
| 计价 | `core/pricing.mjs`、`core/official-prices.mjs`、`core/exchange-rates.mjs`、`core/currencies.mjs` | 费率版本按范围匹配。以整数和小数位数计算，最后在展示边界格式化。公开价格需要确认后才写入，汇率失败时保留可用缓存。 |
| 维护 | `core/maintenance.mjs`、`core/probe.mjs` | 恢复前检查备份并保留恢复副本，重解析使用暂存库。删除范围独立于导出范围，先预览再校验记录指纹。 |
| 界面 | `ui/main.tsx`、`ui/navigation.tsx`、`ui/components.tsx`、`ui/dataViews.tsx` 和各页组件 | 页面共享时间与筛选状态。图表下钻应保留筛选及返回路径。文案修改同步更新 `ui/en.tsv`，两种语言由 Vite 分别构建。 |

OpenAI 模型目录由 `core/official-prices.mjs` 维护，供离线参考价和公开查询地址共用。新增模型时填写新的核验日期，保留旧快照的日期。首次打开或恢复账本时，`seedRates` 按快照日期在事务内补齐未覆盖区间，保留已有规则。在线查询得到的价格变动仍须手动确认。

## 本地验证

```powershell
npm.cmd test
npm.cmd run build
node scripts/verify-language.mjs
node scripts/verify-desktop.mjs
node scripts/benchmark.mjs
node scripts/verify-performance.mjs
```

前两条命令覆盖核心逻辑、类型和双语构建。桌面验收使用 Playwright 驱动 Electron，测试范围包括真实界面、语言与主题持久化、离线设置、支付、备份和恢复。桌面测试会访问限定的公开价格与汇率站点，另用受控响应验证价格确认、失败和缓存逻辑。

性能脚本在 `.local` 生成十万条记录，分别测量入库、重复扫描、增量写入、查询与取消。基准使用合成的混合模型记录，包含可定价和未定价用量，并为部分记录加入计时字段。结果受硬件和数据分布影响。

自有账本的写连接使用 WAL 和 `synchronous=FULL`。每个连接的页缓存目标为 16 MiB，自动检查点间隔为 4,096 页。这样能减少大批量写入时反复读写索引的开销，代价是缓存和临时 WAL 文件可能更大。来源数据库的参数不随之改变。修改这些设置时，还要检查中断续扫、事务回滚和读取中的备份。

`node scripts/verify-daily-flow.mjs --packaged=...` 使用本机真实来源和单独的数据目录，要求当天已有可读取的用量。不要将该目录、账本、导出或真实来源截图提交到仓库。发布步骤见 [Windows 发行](WINDOWS.md)。

## 构建依赖

2.2.0 对构建链使用的 tar 7 和 minimatch 7–10 设定了版本覆盖。更新 electron-builder 时重新检查覆盖是否仍有必要，分别运行 `npm.cmd audit --omit=dev` 和 `npm.cmd audit`，再验证打包结果。

当前稳定版打包工具仍通过 @electron/asar 和 Squirrel 的依赖链引入 glob 7。旧调用方使用回调接口，直接替换为新版会改变接口。跟踪 [GitHub 的 glob 公告](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) 和上游兼容升级。应用采用预打包目录和 NSIS，运行包不含这套开发工具。
