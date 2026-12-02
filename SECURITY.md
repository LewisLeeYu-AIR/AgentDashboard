# 安全策略（Security Policy）

## 支持版本

当前项目处于首个公开版本阶段，安全修复将直接合入主分支并发布补丁版本。

| 版本 | 是否支持安全更新 |
| --- | --- |
| `0.1.x`（`main`） | 支持 |

## 威胁模型与设计边界

AgentDashboard 是面向**单用户可信本机环境**的桌面与本地浏览器监控工具：

- **只绑定本机回环**：内置 HTTP 服务仅监听 `127.0.0.1`（默认端口 `8642`，冲突时回退随机端口），不监听局域网或公网接口，不开启 CORS。
- **同源与内容安全策略**：所有 `/api/*` 路由校验 `Host`、`Origin` 与 `Sec-Fetch-Site`；写操作强制要求 `application/json`；静态页面启用严格 CSP（`script-src 'self'`、`frame-ancestors 'none'` 等）并关闭内联脚本；Electron 渲染进程显式开启 `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true`。
- **禁止通过 HTTP 修改可执行命令**：本机 HTTP 接口不提供写入 `mcp.json` 的能力；`GET /api/credits/mcp` 会对非 `${VAR}` 占位符的手写字面值自动脱敏为 `[REDACTED]`；MCP 环境变量展开仅允许白名单前缀 `WORKBUDDY_*` 与 `AGENTDASH_*`。
- **外部子进程环境变量隔离**：启动外部 CLI（`codex`、`agy`、本机应用启动器）时自动剥离 `AGENTDASH_*`、`WORKBUDDY_*` 与 `ZCODE_CREDENTIAL_SECRET`。
- **不防范同机高权限恶意软件**：若同一台机器上已有其他进程拥有当前操作系统用户权限，其本身可直接读取用户目录与配置；不建议在多用户共享主机上运行。

## 本机只读路径、系统钥匙串与固定外联域名透明清单

AgentDashboard 对外部 AI 工具的配置、数据库、登录态与系统钥匙串**严格只读**，不会修改原工具配置，也不会将原始凭据、Cookie 或对话内容写入自身配置、日志或账本文件。

### 1. 本机读取位置（只读）

| 工具 | 读取路径 / 来源 | 用途 |
| --- | --- | --- |
| Claude Code | `~/.claude/settings.json`、`~/.claude/projects/**/*.jsonl` | 识别当前供应商路由与统计本机 Token |
| Codex | `${CODEX_HOME}`（默认 `~/.codex`）的 `auth.json`、`sessions/`、`archived_sessions/`；调用本机 `codex app-server` | 判断登录态、读取实时额度/重置权益与 Token 计量 |
| Z Code | `~/.zcode/v2/config.json`、`~/.zcode/v2/credentials.json`、`~/.zcode/cli/rollout/`；通过 `@napi-rs/keyring` 只读访问系统钥匙串服务 `ZCode Credential Encryption` | 解密本机已有登录态（仅在内存使用），查询 Coding Plan 额度与重置次数，归属本机 Token |
| WorkBuddy | `~/.workbuddy/workbuddy.db`（只读 SQLite）；进程环境变量 `WORKBUDDY_COOKIE` / `WORKBUDDY_TOKEN` | 读取本机已用积分或直连官方接口查询账户积分与每日领取状态 |
| Antigravity | `%LOCALAPPDATA%/agy/bin/agy.exe` 或 `PATH` 中的 `agy`（运行只读 `-p /usage --output-format json`） | 读取模型组 5 小时与每周额度 |
| DeepSeek Harness | `${DSH_HOME}`（默认 `~/.dsh`）的 `.credentials.yaml`、`cordis.patch.yml`、`profiles/`、`sessions/` | 发现服务商配置、读取账户余额与本机会话统计 |
| Hermes | `${HERMES_HOME}`（Windows 默认 `%LOCALAPPDATA%/hermes`）的 `config.yaml`、`auth.json`、`.env`、`state.db`（优先只读打开，仅在 SQLite WAL 待恢复时以读写模式完成恢复且不改动业务数据） | 发现服务商配置、读取官方余额与本机用量统计 |

### 2. 自身数据落盘位置

| 目录 | 文件 | 说明 |
| --- | --- | --- |
| `%APPDATA%/AgentDashboard/`（可由 `AGENTDASH_DATA_DIR` 覆盖） | `config.json`、`manual.json`、`runtime.json`、`last-known.json`、`history.json`、`mcp.json`、`credits.json`、`token-meter/ledger.json` | 仅保存设置、规范化数值、匿名 SHA-256 哈希标识与环境变量引用名，不存凭据明文或原始对话 |
| `%APPDATA%/agent-dashboard/`（设置 `AGENTDASH_DATA_DIR` 时为 `<dir>/electron-user-data/`） | `folder-window.json` 与 Electron 单实例锁 | 窗口位置记忆与桌面端单实例状态 |

### 3. 固定外联 HTTPS 域名（仅在对应工具已配置且可用时请求，禁止重定向）

| 通道 | 固定官方域名 | 触发条件 |
| --- | --- | --- |
| Claude Code / DeepSeek Harness / Hermes（DeepSeek） | `https://api.deepseek.com`、`https://platform.deepseek.com` | 本机配置了对应 DeepSeek 端点与凭据 |
| Claude Code（Kimi） | `https://api.kimi.com` | `~/.claude/settings.json` 指向 Kimi Coding 端点 |
| Claude Code / Z Code（智谱 / Z.ai） | `https://open.bigmodel.cn`、`https://api.z.ai`、`https://zcode.z.ai` | 本机配置了智谱或 Z Code Coding Plan 凭据 |
| Hermes（小米 MiMo） | `https://api.xiaomimimo.com`、`https://token-plan-cn.xiaomimimo.com` | Hermes 配置了对应 MiMo 端点与凭据 |
| WorkBuddy | `https://www.workbuddy.cn` | 设置了 `WORKBUDDY_COOKIE` / `WORKBUDDY_TOKEN` 或启用 MCP 扩展 |
| 自定义额度来源 | 用户显式填写的 `https://` 地址或本机回环 `http://127.0.0.1` / `[::1]`（拦截 `169.254.x.x`、`0.0.0.0`、`fe80::` 等） | 仅在用户主动添加并启用卡片或点击测试时请求 |
| Agent 动态（默认关闭） | 仅当用户显式设置 `AGENTDASH_NEWS_MCP_URL`（须为 `https://`） | 默认零外联，未配置不发起任何请求 |

## 报告安全漏洞

如发现潜在安全漏洞、凭据泄漏面或权限绕过问题，请**不要直接在公开 Issue 中披露复现细节**：

1. 优先使用 GitHub 仓库的 **Security → Advisories → Report a vulnerability** 私密提交。
2. 提交时请尽量附上：受影响版本、最小复现步骤、影响面评估及建议修复方向。
3. 我们会在确认后尽快评估并发布修复版本与致谢说明。
