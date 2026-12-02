# Token 计量与额度估算方案

状态：计量模块、HTTP 接口、CLI 与页面已实现（术语定义见 [CONTEXT.md](../CONTEXT.md)）。

目标：先统计 Codex、Z Code 的已报告 Token，再让同一计量模块接入其他宿主或额度类型。默认分别展示各主体的报告用量、规则换算值和估算值。

## 1. 结论与范围

两家都有可直接读取的 Token 记录，不需要先从额度百分比倒推。

| 需求 | 第一版处理方式 |
|---|---|
| Codex 消耗了多少 Token | 读取 rollout 用量事件，按会话处理累计计数与重复通知 |
| Z Code 消耗了多少 Token | 读取 model-io 请求日志，按真实请求去重并累计 usage |
| 今日、本周、套餐窗口的用量 | 根据事件时间及明确的周期定义汇总 |
| 类似工具的 Token | 增加一个数据 Adapter，复用账本与汇总逻辑 |
| 已报告 Token 对应多少积分 | 通过带版本的供应商规则计算，单独标注 |
| 只有额度比例，没有 usage | 有明确 Token 上限时按规则换算；否则只能给出有条件的估算或不可得 |

第一版不修改客户端配置、不接管 HTTPS 流量、不发送付费用于探测的模型请求。计量按现有刷新触发，关闭仪表盘后仍可在下次打开时补读客户端已经落盘的记录。

## 2. 已核对的事实

### 2.1 Codex

本机 `~/.codex/sessions/**/*.jsonl` 存在以下字段：

```text
session_meta.payload.id / session_id
session_meta.payload.model_provider / creator_account_id（部分版本）
turn_context.payload.model / effort / turn_id
event_msg.payload.type = token_count
event_msg.payload.info.total_token_usage
event_msg.payload.info.last_token_usage
```

用量明细包含 `input_tokens`、`cached_input_tokens`、`cache_write_input_tokens`、`output_tokens`、`reasoning_output_tokens`、`total_tokens`。旧版本缺少某明细时应保留未知状态。

对三份本机会话的只读检查发现：有重复的累计通知；非重复的正增量样本与对应 `last_token_usage` 一致。因此不能把每一行累计总数相加，也不能无条件累加每一行 last usage。

官方 app-server 提供 `thread/tokenUsage/updated`。这些通知与其连接管理的活动会话有关，新启动一个 app-server 不等于订阅其他 Codex 实例的全部用量。第一版以落盘记录为主，后续实时输入也必须经过同一去重账本。[OpenAI app-server 文档](https://learn.chatgpt.com/docs/app-server)

### 2.2 Z Code

本机已发现 `~/.zcode/cli/rollout/model-io-*.jsonl`，每条 `model_io` 记录具有：

```text
sessionId / turnId / requestId / attempt
model.providerId / model.modelId
startedAt / completedAt / querySource
response.responseId
response.usage.{inputTokens,outputTokens,totalTokens,cacheReadTokens,cacheWriteTokens}
```

核对时，共发现 65 条本地请求记录，其中 64 条有完整的输入、输出与总量；1 条没有可用 usage。跨文件未发现重复身份。按记录中的套餐标识分组：

| 记录中的 providerId | 有 usage 的请求 | 报告的总 Token |
|---|---:|---:|
| `account:bigmodel-individual-coding-plan` | 47 | 15,286,711 |
| `account:bigmodel-start-plan` | 17 | 5,838,124 |

以上是核对时本机这些文件的记录范围，不是账户全部用量，也不是完整自然周。不得把两个套餐的用量一起套用到当前 Coding Plan 的额度百分比。

已核对的记录都满足 `totalTokens = inputTokens + outputTokens`，缓存命中数是输入明细；尚未采到非零 cache write 的样本，其归属需在对应版本 Adapter 中进一步确认。失败记录没有 usage 时标为未知，不填成 0。

`~/.zcode/v2/sessions/` 中本次抽查的两份导入会话没有用量字段，不能因为文件存在就认定所有桌面历史都已覆盖。尚未发现的日志布局与远端会话保持 `coverage=unknown`。

官方 Chat Completion 定义了输入、输出、缓存和总量字段，可用于后续 API Adapter 的字段核对；本地 camelCase 日志仍需单独做版本映射。[Z.AI 用量字段](https://docs.z.ai/api-reference/llm/chat-completion)

### 2.3 原生额度与 Token 是两套数据

截至核对日期，智谱文档说明：模型积分按输入、缓存命中和输出的不同抵扣系数计算，并存在时段调整；MCP 也可消耗积分。五小时积分按请求消耗时间滚动恢复，套餐周另有起点。[智谱用量规则](https://docs.bigmodel.cn/cn/coding-plan/overview)

据此得出的设计约束：不能把额度下降 1 个百分点固定换成 N 个 Token，也不能把恢复与新增消耗抵销后的净变化当作真实用量。

原有 `UsagePanel` 对主指标历史做差，单位可能是金额或百分点；`HistoryPoint` 只保存主指标。此次 Codex、Z Code 改用 `TokenPanel`，从请求账本读取每日 Token。CC 保留原有主指标历史。`burn` 在 core 聚合完成后投影，避免各 provider 重复维护计量器。

## 3. 数据处理结构

```mermaid
flowchart LR
  C[Codex rollout] --> A[数据 Adapter]
  Z[Z Code model-io] --> A
  F[以后接入的 usage 或计数器] --> A
  A --> N[归一化观测]
  N --> L[去重与修订账本]
  L --> Q[按主体和周期查询]
  Q --> T[报告 Token]
  Q --> R[带版本的额度规则]
  R --> E[规则换算或条件估算]
  T --> U[HTTP / CLI / 仪表盘]
  E --> U
```

使用项目现有 Node + TypeScript。第一版用标准文件操作保存紧凑 JSONL 账本和原子游标文件，不增加运行依赖。若以后评估 SQLite，必须先验证 Node 20 与 Electron 的兼容性，不能直接依赖本机 Node 24 的可选能力。

对外只提供 `sync()` 和 `query()`。文件位置、半行处理、重复通知、累计差分和规则映射集中在模块内部。

## 4. 统一数据契约

以下为设计契约摘录；完整实现类型见 `core/token-meter/types.ts`。HTTP 返回 `TokenReport`，包含 `summaries`、范围、最近同步时间和独立计量问题。`AgentSnapshot` 仅新增可选 `burnNote`，保留原有字段。

```ts
interface UsageScope {
  agentId: string;                 // 宿主
  providerId: string;              // 请求发生时的上游标识
  accountRef: string | null;       // 本地匿名引用；未知时禁止自动归并
  planRef: string | null;
  modelId: string | null;
  reasoningEffort: string | null;
  serviceTier: string | null;
  isolationKey: string | null;     // 包含关系未知的派生会话，单独呈现
}

interface TokenVector {
  inputTokens: number | null;      // 包含已归一化的缓存输入
  outputTokens: number | null;     // 包含已归一化的推理输出
  cachedInputTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningOutputTokens: number | null;
  totalTokens: number | null;
}

interface UsageObservation {
  observationId: string;           // 规范化观测身份，与文件名无关
  scope: UsageScope;
  streamId: string;
  requestKey: string | null;       // 会话/请求/attempt 的匿名组合键
  responseKey: string | null;
  observedAt: string;              // 请求完成或累计通知的原始时间
  basis: 'request' | 'cumulative';
  tokens: TokenVector;
  lastTokens: TokenVector | null;
  issues: string[];
  schemaVersion: string;
}

interface TokenSummary {
  scope: UsageScope;
  range: { from: string; to: string; timeZone: string }; // [from,to)
  reported: TokenVector;
  method: 'reported' | 'counter-delta' | 'mixed';
  coverage: 'partial' | 'unknown' | 'warming';
  records: number;
  unknownUsageRecords: number;
  issues: Array<{ code: string; count: number }>;
  daily: Array<{ date: string; tokens: number | null; coverage: string }>;
  unallocatedTokens: number;
  calculatedQuota: null | {
    value: number; unit: string; ruleVersion: string;
  };
  estimatedTokens: null | {
    low: number; high: number | null;
    method: 'rule-bounds' | 'calibration';
    assumptions: string[];
  };
}
```

- 第一版不输出 `coverage=complete`。本机文件不能证明整个账户或整个周期已经完整覆盖。
- 父项数量明确而某明细缺失时，保留父项，明细为 `null`。
- 无记录与已确认的零用量不同。未知记录不得自动补零。
- 账户引用只来自可确认的会话元数据；不能用当前配置重写历史所属账户。持久化时使用匿名引用，不保存账号原文或密钥。未知账户按本机原始上游/套餐分组供查阅，标明「账户未确认」，不视为与额度账户已绑定。
- `providerId` 的别名映射必须有证据。相同套餐名称不代表同一账户；跨客户端物理请求重叠无法确认时，不提供声称完整的跨宿主合计。

## 5. 核心计量规则

### 5.1 输入、缓存、输出与推理

统一口径：

```text
总 Token = 输入总 Token + 输出总 Token
```

缓存和推理明细只用于拆分展示、规则换算，不再次加进总量。OpenAI 文档明确说明两种明细已包含在父项中；用量缺失也不代表零。[OpenAI 用量定义](https://developers.openai.com/api/docs/guides/agents-api/observability)

不同协议的原始字段含义可能不同。例如当前 Claude 日志的普通输入、缓存读取和缓存写入可能分列，必须先在其 Adapter 中归一化，不能把所有同名 input 字段都当成同一口径。先保留上游报告的 total，父子项不一致时报告问题，不静默改数。

所有 Token 必须为非负安全整数。缺失、非有限数、越界整数与负数均不能当作合法 Token。

### 5.2 Z Code 请求去重

1. 已知上游账户和响应身份时，优先用供应商、账户、`responseId` 确定物理请求。
2. 缺少响应 ID 时，在本机数据范围内使用宿主、会话、`requestId`、`attempt`；缺少这些身份则标为无法可靠去重。
3. 同一请求的重复最终日志只计一次；累计的流式更新覆盖该请求的先前快照，不逐段相加。
4. 同一逻辑请求重试后实际产生了不同响应，分别记录；有 usage 的失败或中断请求也要计入。
5. 空 usage 的失败请求增加未知记录数，不认定为免费或零消耗。
6. 原始 providerId、modelId、querySource 取自当次记录；`session_title` 等辅助请求也纳入其实际计量主体。

### 5.3 Codex 累计差分

按稳定会话及计数范围合并观测，再按原始时间处理：

```text
累计值重复：增量为 0，不重复记 last usage。
累计值正常递增：增量 = 当前累计 - 上次累计。
累计值下降：识别重置、分叉、修订或格式变化；不能一律当成新消耗。
```

每条记录先保留为可修订的观测，不能只保存不可恢复的已算增量。归档文件、文件复制和实时通知的重复观测合并到相同会话；迟到的旧观测触发该流重放，不再累加一份。

没有前置基线时：有证据确认会话从零开始才使用零基线；有有效的当次 last usage 时可记录该次报告值，其余累计来源保持未分配状态。不能把未知历史累计全部算进今日。

若计数下降原因不明，隔离该段并降低 coverage；明确的新计数周期才建立新 epoch。上下文压缩、会话分叉和模型切换不能自动视为归零。

累计增量与当次 last usage 一致且语义已验证时，可按该次请求完成时间记账。若一次通知聚合多个请求且横跨日期边界，保留时间区间及未分配量，不按比例虚构每日明细。

父会话累计是否包含子 Agent 用量也须由数据格式声明。未确认时分别呈现，不盲目把父总数与子总数再次相加。

### 5.4 周期

| 周期 | 定义 |
|---|---|
| 自然日 | 指定时区当天 00:00 至次日 00:00 |
| 自然周 | 指定时区周一 00:00 至下周一 00:00 |
| 滚动五小时 | 查询时刻前五小时至查询时刻 |
| 套餐周 | 上游给出的订阅周期起点至下一起点 |
| 固定额度窗口 | 上游明确提供的窗口起止时间 |

统一保存 UTC，查询时使用 IANA 时区；本机默认 `Asia/Shanghai`。全部区间采用 `[from,to)`，边界事件只进入一个桶。

Z Code 的五小时积分按滚动窗口查询，不能用 `nextResetTime - 5h` 倒推全部用量区间。`tokenCounterPeriod=week` 的“本周”仍是自然周；若显示套餐周必须单独标注。未知的 Codex 窗口语义不得由“通常五小时”代替。

## 6. 类似额度如何计算

按可用证据选择处理路径，不能只凭百分比决定：

| 可取得的数据 | 输出 |
|---|---|
| 请求 usage 或可验证的累计计数 | 报告 Token / 累计差分 |
| 原生单位确定为 Token，且总量与周期明确 | 按上限和使用比例计算，保留比例取整误差 |
| 原生单位为积分，且 Token 分项与抵扣规则明确 | 根据真实 Token 计算理论积分，和原生额度并列核对 |
| 只有积分与权重，没有 Token 分项 | 满足全部假设时提供 Token 区间，不能给唯一实测值 |
| 只有百分比、未知积分规则 | 有有效校准样本时给条件估算，否则不可得 |

### 6.1 规则换算

规则按供应商、套餐、实际模型、服务档位、事件时间及生效版本选择。保留 `sourceUrl`、`verifiedAt`、`effectiveFrom`、`effectiveTo`；过期或缺失版本不自动套用旧系数。

设计中的积分计算形式为：

```text
模型积分 = 时段系数 × (a × 未缓存输入 + b × 缓存命中输入 + c × 输出) / 10000
总积分 = 模型积分 + 可确认的工具积分
```

其中输入先对齐供应商费用明细口径；缓存写入语义不明时不自行归类。工具积分单独记录，不冒充 Token。官方规则若含额外项，应由对应规则函数处理，不能强塞进三个权重。

当前智谱的模型、时段及工具项依据前述官方页面；不在核心算法中永久写死具体系数。金额型额度采用另一种规则函数，仍不与积分、请求数直接混加。计算中使用定点整数或有理数系数，避免浮点累加误差。

### 6.2 从额度反推 Token

若只知道积分 C 和三个正权重，存在多个 Token 组合可以得到同一 C。只有模型、时段、工具扣费及适用规则全部明确时，才可以给条件范围：

```text
k_min = 最低的每 Token 积分
k_max = 最高的每 Token 积分
C / k_max ≤ Token 总量 ≤ C / k_min
```

必须先扣除已知的非 Token 消耗；存在未知工具或其他设备消耗时，不输出虚假的精确区间。若不知道正的最小权重，上界也可能不可确定。

对没有公开权重的额度，可用“同一主体、同一有效窗口中的报告 Token 与额度消耗”形成校准样本。估算系数只是特定工作负载下的经验关系；模型、缓存比例、推理强度或规则变化后需要重新验证，界面使用 `≈` 与假设说明。

以下情况拒绝直接校准：额度恢复/升级/重置、账户切换、遗漏的其他设备用量、计量记录不完整、快照口径不一致、变动过小或存在未结算延迟。滚动额度需先计算已经退出窗口的消耗，否则净下降不能作为新消耗。

整百分点快照的两次差值可能有约一个百分点的量化误差；小于或接近该误差的样本不能用于产生“精确每百分点 Token”。第一版默认不开启无依据的经验换算。

## 7. 采集与持久化

规范观测、适配器状态和字节游标一起保存为 `ledger.json` 原子检查点（先写临时文件并 fsync，再 rename），替代两个文件的分步提交。每次提交裁剪 90 天以前的观测，Codex 每条流额外保留一条前置基线和已知隔离状态。损坏的检查点不会被自动覆盖。查询只声明本机日志的部分覆盖；派生/分叉会话的包含关系未知时单列，不加入宿主合计。

目录：`%APPDATA%/AgentDashboard/token-meter/`（非 Windows 跟随 core 数据目录）。

- `ledger.json`：规范化身份、时间、模型、数字、修订、文件身份、完整行字节偏移与适配器状态。
- `writer.lock`：core 与 CLI 共用的进程写锁；进程退出后的残留锁可通过进程存活检查恢复。
- 原始请求正文、回答、headers、token、cookie 均不进入账本、错误信息与测试夹具。

逐行流式读取，偏移按字节计算；末尾半行不提交游标。文件缩短或头部身份改变时重扫该文件，已有规范观测身份仍负责去重。不能把文件路径、mtime 或 Token 数值本身当成请求身份。

提交顺序：写临时检查点并确认文件持久化，再原子替换整个检查点。若中途退出，旧检查点仍可重放源日志；规范观测身份负责去重。进程内 `sync()` 单飞，跨进程拿到写锁后重读最新检查点。实际断电和文件系统硬件故障不属于本次验收范围。

首次回填受时间预算约束，尚未完成时返回 `coverage=warming` 与现有缓存，不拖慢额度读取。缺权限或文件损坏时返回独立的计量问题，不把健康的额度来源改成离线。

保留最近 90 天的规范化观测，并保留每条累计流在保留边界前的基线。日志移入归档或删除后，已确认的数字账本仍可查询；保留范围外的数据不承诺恢复。

## 8. 与现有程序连接

实现结构：

```text
core/token-meter/
  index.ts          # sync/query，对调用方隐藏采集和账本细节
  types.ts          # 规范化观测与查询结果
  ledger.ts         # 幂等、修订、游标与重放
  periods.ts        # 自然周期、固定窗口、滚动窗口
  rules.ts          # 原生额度规则及条件估算
  adapters/
    codex.ts        # Codex 事件映射
    zcode.ts        # Z Code model-io 映射
scripts/token-usage.ts
```

对外接口（省略报告类型定义）：

```ts
interface TokenMeter {
  sync(options: { signal?: AbortSignal; budgetMs: number }): Promise<void>;
  query(scope: Partial<UsageScope>, range: {
    from: string; to: string; timeZone: string;
  }): Promise<TokenReport>;
}
```

只读 `GET /api/tokens` 接受 `agent`、`provider`、`account`、`plan`、`model`、`period`、`timezone`，或成对的 `from/to`。时间范围最多 31 天；不接受任意本地文件路径，不触发额度请求或扫描。扫描由快照刷新触发，每批约 200ms，首次回填最多连续 30 秒，后续刷新继续。

1. core 对单一日志主体投影 `burn`；多个主体不自动合计。renderer 在下方面板选定主体后，LCD 使用同一主体的周期报告，并标「已报」。不据此断言它与当前额度属于同一账户。估算值不塞入 `burn`。
2. 额度请求和 Token 读取分别处理错误；Token 不可得时保留额度，消耗显示「—」。
3. 需要查看完整明细的界面读取 `/api/tokens`；一周 Token 图按账本的每日事件汇总，不再将额度主指标差值改名为 Token。
4. 当前 Claude Code 的日志归一化能力后续迁移到同一入口，避免三家再各写一套分桶。
5. 规则版本、统计覆盖范围与 `≈` 估算标识保留在查询结果中，调用方不能丢掉后只取一个裸数字。

可运行的 CLI：

```text
npm run tokens -- --agent codex --period day
npm run tokens -- --agent zcode --period rolling-5h --provider account:bigmodel-individual-coding-plan
npm run tokens -- --agent zcode --period calendar-week --format json
```

## 9. 验收条件

| 场景 | 必须满足 |
|---|---|
| 输入 5000、其中缓存 1500；输出 900、其中推理 200 | 总量 5900，不是 7600 |
| 同一响应被日志重放、复制或归档 | 不增加消耗 |
| 同一响应的累计流式更新 | 更新该响应，不逐段累加 |
| 两次实际请求属于一次逻辑重试 | 有不同有效请求身份时分别记录 |
| 失败请求报告 usage / 不报告 usage | 前者计入，后者保留未知记录 |
| Codex 累计 100→160→160→210 | 已知基线后的新增量为 110 |
| Codex 首条累计含无法定位的历史 | 不全部计入今日 |
| 计数下降、模型切换或会话分叉 | 有证据才换 epoch，未知则隔离 |
| 跨日增量没有单次完成时间 | 保留未分配区间，不伪造每日精度 |
| 断电发生在写账本与保存游标之间 | 重放后数值不重复 |
| 一个会话在两个套餐之间切换 | 分别记账，不按当前配置追溯覆盖 |
| 五小时前的用量退出滚动窗口 | 不当作新的负 Token 或充值事件 |
| 只有额度比例、缺少换算规则 | 返回不可得或显式估算，不返回实测值 |
| 其他客户端也用了同一账户 | 不声称本机账本覆盖整个账户 |
| 回填超时或日志不可读 | 主表额度仍可用，Token 显示相应状态 |

## 10. 实施顺序与当前交付

1. 实现两个 Adapter、统一账本及上述边界测试，先提供只读 CLI。
2. 增加 `/api/tokens` 并连接 Codex/Z Code 的 `burn`，完成正常界面的真实数据核对。
3. 将一周 Token 展示接到事件账本，保持额度原生读数独立。
4. 接入版本化额度规则，再评估是否启用经验校准。

已完成：两个 Adapter、90 天原子账本、只读查询 API、CLI、七天 Token 柱图、90 天热力图、主体选择与 LCD 周期联动，以及独立的版本化换算函数。AUTO：Codex 使用本周，Z Code 使用滚动五小时。显式选择窗口时，Codex 因窗口语义未确认显示不可得；可切换今日/本周查看。

当前范围：Codex/Z Code 均为本机已落盘记录；损坏记录和不明累计回落保持未知。Claude Code 的 Token 统计仍保留在独立 provider 路径。公开规则自动更新、账户别名自动绑定和经验校准均未启用。HTTP 的 `calculatedQuota` / `estimatedTokens` 暂为 `null`；显式规则通过下面的转换 CLI 使用。

## 11. 通用额度换算程序

`npm run tokens:convert -- <calculation.json>` 支持三种模式：

- `token-limit`：原生额度明确以 Token 计量，给出上限、已用比例和比例取整步长。可运行示例：`npm run tokens:convert -- docs/examples/token-limit.json`，输出 24,500–25,500 Token 的范围。
- `quota-from-tokens`：提供 `tokens`、`rule`、`context`，按已报告分项计算理论积分。使用有理数运算，结果保留精确分子、分母。
- `tokens-from-quota`：提供 `consumed`、`rule`、`context`、`assumptions`，得到条件 Token 区间。不能输出唯一实测值。

积分模式的结构见 `core/token-meter/rules.ts`。规则必须指定上游、套餐、模型、服务档位、生效起止、核对时间、来源 URL 和每 Token 权重；时段系数及非 Token 扣费必须明确提供。分数格式为 `{ "numerator": 1, "denominator": 10000 }`。不提供无版本的默认 Codex/智谱系数。

反推模式还必须明确提供 `assumptions: { "completeScope": true, "settled": true, "noRecoveryOrReset": true }`。这些字段代表调用者已经验证的条件；程序不能代替调用者证明它们。规则过期、主体不匹配、工具用量未知或滚动恢复未排除时拒绝换算。

只有额度百分比、没有真实 Token 上限或有效规则时，继续返回不可得，不将百分比乘以猜测系数。
