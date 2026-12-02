# Provider 能力与验证矩阵

本文件说明各内置 AI 工具与自定义额度来源的数据采集通道、降级策略与验证状态。核心原则：**对外部工具配置、数据库与钥匙串严格只读；未知/缺失永不显示为零额度；不将演示数据冒充真实读数**。相关术语见 [CONTEXT.md](../../CONTEXT.md)。

## 总览矩阵

| 工具 / 来源 | 读取方式与数据通道 | 降级路径 | 验证状态 |
| --- | --- | --- | --- |
| **Claude Code** | 只读 `~/.claude/settings.json` 路由至 DeepSeek 余额 / Kimi Coding（5h + 月）/ 智谱 Coding Plan（5h + 周或余额）；统计 `~/.claude/projects/**/*.jsonl` Token（按 `uuid` 去重） | `manual.json` → 本机 Token 计数 → `no-data` | DeepSeek / 智谱 / Kimi 正常读数已实机验证；Kimi 401 拒绝形态为单测覆盖 |
| **Codex** | 主通道：`codex app-server` 本地 stdio JSON-RPC 实时读取（5h/周窗口 + 重置权益）；兜底：`${CODEX_HOME}`（默认 `~/.codex`）`sessions/**/rollout-*.jsonl`；账本同步 Token 用量 | `app-server` → `rollout` 离线快照 → `no-data`（未安装）/ `auth-required`（已安装缺登录） | 已实机验证 |
| **Z Code** | 只读 `~/.zcode/v2/config.json` 与 `credentials.json`（兼容 `enc:v1` 与系统钥匙串 `enc:v2:os`），查官方 Coding Plan 5h/周额度与只读重置次数接口；`~/.zcode/cli/rollout/` 统计 Token | 额度与重置双通道独立降级；`manual.json` 可兜底 | 个人 Coding Plan 已实机验证；团队套餐 / Start Plan 暂未接入 |
| **WorkBuddy** | 环境变量 `WORKBUDDY_TOKEN` / `WORKBUDDY_COOKIE` 直连官方积分与每日领取接口；可选本地 `mcp.json` MCP 扩展；只读 `~/.workbuddy/workbuddy.db` 累计积分与周期基线 | MCP → 官方直连 → 本机 SQLite 已用积分 → `no-data` | 已实机验证 |
| **Antigravity** | 调用本机 `agy` CLI（要求 `>= 1.1.11`）运行只读 `-p /usage --output-format json`，按模型组展示 5h 与每周额度 | 未安装 / 旧版本 / 未登录均返回明确占位状态，不泄露 OAuth 链接 | 已实机验证 |
| **DeepSeek Harness** | 只读 `${DSH_HOME}`（默认 `~/.dsh`）profile、凭据引用与会话日志（含 zstd），按服务商拆卡并查官方 DeepSeek 余额 | 未配置显示单张引导卡；查询失败保留本机用量说明 | 账号余额已实机验证 |
| **Hermes** | 只读 `${HERMES_HOME}`（Windows 默认 `%LOCALAPPDATA%/hermes`）配置与 `state.db`（WAL 待恢复时安全恢复），支持 DeepSeek 与小米 MiMo 官方余额 / Token Plan | 未配置显示引导卡；未支持服务商仅展示明确归属的本机用量 | DeepSeek / MiMo 按量已实机验证；MiMo Token Plan 仅单测覆盖 |
| **自定义额度来源** | 支持 New API、Sub2API 与自定义 JSON GET 映射；凭据经 `AGENTDASH_QUOTA_*` 环境变量注入 | 仅内存保留，失败保留上次读数与原采集时间 | 模拟上游与单测全覆盖；真实第三方实例欢迎社区反馈 |

## 各通道关键实现约束

### Claude Code
- 按 `~/.claude/settings.json` 中的 `ANTHROPIC_BASE_URL` 自动路由（兼容 ccSwitch 切换）；支持 `api.deepseek.com`、`api.kimi.com`、`open.bigmodel.cn`、`api.z.ai`。
- 智谱业务层 401（HTTP 200 + `code: 401`）与 HTTP 401/403 均归类为 `auth-required`。
- 若 `ANTHROPIC_BASE_URL` 指向本地代理占位地址或官方未暴露额度接口的端点，则自动回落至本机 Token 统计或 `manual.json`。

### Codex
- 实时通道通过解析 `codex.exe` 或 npm shim 对应的 JS 入口直接启动 `codex app-server`（不经由 `shell: true`，并剥离仪表盘专用环境变量），超时 8 秒自动回收进程树并回落到 rollout 离线快照。
- 重置权益来自 `rateLimitResetCredits`，仅计入可用权益并以最早过期时间作为保守到期提示。
- `CODEX_HOME` 同时作用于额度适配器与 Token 计量账本；空白机无配置目录时返回 `no-data`。

### Z Code
- 仅启用且使用官方 HTTPS 域名的内置个人 Coding Plan 配置会发起只读查询，禁用重定向。
- 重置次数接口独立维持 60 秒缓存、单飞与 `1/2/5/15` 分钟退避，不领取、不核销。
- `@napi-rs/keyring` 访问系统钥匙串失败时静默降级为“账户未确认 / 需登录”，不阻塞额度读取。

### WorkBuddy、Antigravity 与其他工具
- WorkBuddy 每日积分领取卡仅展示只读状态（`0/1` 或 `1/1`），不自动代签。
- Antigravity 若检测到 CLI 进入交互式认证提示会立即终止子进程并屏蔽原始输出，仅返回 `auth-required`。
- 详细字段映射与自定义额度模板见 [查询通道说明](../query-channels.md)。
