# 查询通道重整

## 自定义额度来源

在设置页添加来源后，可以在保存或启用前执行一次测试。启用并保存后，每个来源在首页卡包与总览中单独显示，并可打开详情。停用后停止查询。内置额度、WorkBuddy MCP 和手动录入继续使用各自的配置入口。

| 模板 | 填写内容 | 读数 |
| --- | --- | --- |
| New API | 服务地址、用户 ID 和控制台访问令牌的环境变量。每美元额度单位默认 `500000`，以实例配置为准 | 通过 `GET /api/user/self` 读取账户剩余额度，按每美元额度单位换算 |
| Sub2API | 服务地址和 API Key 环境变量。地址末尾可带 `/v1` | 通过 `GET /v1/usage` 读取钱包余额、密钥上限或订阅窗口。存在多项指标时，卡片显示最多两个，优先显示有明确上限的窗口 |
| 自定义 JSON | 只读 GET 端点、额度字段的点分路径、字段含义和单位。可选填上限、重置时间字段和窗口类型 | 支持绝对剩余量、剩余比例，也能用上限和已用量计算剩余。百分比以 100 为上限，重置时间使用带时区的 ISO 8601 字符串 |

例如，接口返回 `{"data":{"remaining":250,"limit":1000,"resetsAt":"2026-11-20T00:00:00+08:00"}}` 时，填写 `data.remaining`、`data.limit` 和 `data.resetsAt`。卡片显示剩余 25%。若接口返回 `{"usedPercent":65}`，选择「%」和「已用量」，填写 `usedPercent`，卡片显示剩余 35%。数字字段支持 JSON 数字以及十进制数字字符串。

每个凭据以 `AGENTDASH_QUOTA_` 开头的变量名引用。建议为不同服务使用独立变量。New API、Sub2API 使用 Bearer 认证。自定义 JSON 可用 Bearer、`X-API-Key` 或无认证。网络地址使用 HTTPS，本机可用 `http://127.0.0.1:端口` 或 `http://[::1]:端口`。地址仅填写服务路径。查询禁止重定向。测试、快照与错误提示只返回标准化读数或状态，原始响应和凭据值留在进程内。

用 PowerShell 7 临时配置凭据时，先退出正在运行的 AgentDashboard，再在同一终端执行以下命令。设置页填写 `AGENTDASH_QUOTA_EXAMPLE`。

```powershell
$env:AGENTDASH_QUOTA_EXAMPLE = Read-Host '输入额度查询凭据' -MaskInput
npm start
```

配置保存在 `config.json` 的 `quotaSources` 项中，最多 12 个。自定义读数仅保留在运行内存，同一来源查询失败时保留上次读数和时间。服务、映射或凭据变更后重新取数。当前支持 GET 和字段映射，其他协议或鉴权方式需要单独的适配器。设计与接口参考 [CC Switch 查询手册](https://github.com/farion1231/cc-switch/blob/main/docs/user-manual/en/2-providers/2.5-usage-query.md)、[New API 用户接口](https://github.com/QuantumNous/new-api/blob/main/controller/user.go)与 [Sub2API 用量端点](https://github.com/Wei-Shaw/sub2api/blob/main/backend/internal/handler/gateway_handler.go)。

## 内置查询通道

内置服务商直连优先，MCP 为显式扩展。HTTP 单次 5 秒、总计 12 秒，外层 15 秒。网络错误和 5xx 最多重试一次；认证失败不重试，429 遵守 Retry-After。失败保留成功读数及原始采集时间。

Qoder 停止注册、查询和展示，旧磁盘记录保留。DeepSeek Harness 和 Hermes 按服务商配置生成卡片，不汇总账户余额。共享账户请求合并，凭据只在 core 内存使用。

DSH_HOME 默认 ~/.dsh，读取 profile、home 覆盖和共享凭据。Hermes 尊重 HERMES_HOME 与平台目录，只读配置；state.db 优先只读打开，失败（如写入方遗留 WAL 待恢复）时退回读写打开让 SQLite 完成恢复，不改数据内容。本机 Token 仅统计归属明确的记录。

Hermes 的 DeepSeek 和小米 MiMo 使用官方账户接口：DeepSeek 查询账户总余额；MiMo 按量付费查询可用余额（含可用授信，扣除冻结金额），Token Plan 中国区个人版查询周期剩余积分及重置时间。仅向对应官方 HTTPS 端点发送凭据；凭据缺失、认证失败及查询异常不视为零额度。同端点配置合并为一张卡，不区分同端点的多个账户。账户余额和本机 Token 用量分别计量。

参考 CC Switch 的 usage 查询、dsh_config、dsh_account 和 hermes_config 实现。无需安装 CC Switch，不修改原工具配置或登录态。

### 本地 MCP 扩展安全说明

若需要为 WorkBuddy 绑定自定义 MCP 服务，请在本机 `%APPDATA%/AgentDashboard/mcp.json`（或 `AGENTDASH_DATA_DIR/mcp.json`）编辑，或运行 `node tools/mcp-credits/connect.mjs` 写入配置。为避免通过本机 HTTP 修改可执行命令，设置页仅提供只读预览与服务探测，不提供网页端写入 `mcp.json`。凭据请使用 `${WORKBUDDY_*}` 或 `${AGENTDASH_*}` 环境变量占位符。

## 验证边界说明

- **已实机只读验证**：Claude Code（DeepSeek / 智谱 / Kimi 正常读数）、Codex（`codex app-server` 与 rollout）、Z Code（个人 Coding Plan 额度与重置权益）、WorkBuddy（直连与本机 SQLite）、Antigravity CLI、DeepSeek Harness（账号余额）、Hermes（DeepSeek 与 MiMo 按量付费）。
- **仅经单测或模拟上游验证（欢迎社区实机反馈）**：New API / Sub2API 真实实例、小米 MiMo Token Plan 真实账户、Z Code 团队套餐 / Start Plan、Kimi 认证拒绝响应细节、5 小时 / 24 小时长期连续轮询稳定性。
