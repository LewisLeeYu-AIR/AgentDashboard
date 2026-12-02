# WorkBuddy MCP 扩展（可选）

WorkBuddy 的可选只读 MCP 适配器（支持 stdio / 本机 HTTP）。AgentDashboard 已内置 WorkBuddy 官方直连读取器，仅在你需要显式通过 MCP 通道接入时使用本工具。

## 凭据与安全

- 从进程环境变量读取 `WORKBUDDY_COOKIE` 或 `WORKBUDDY_TOKEN`，不写入仓库、不落盘、不打印明文。
- 提供只读工具：`workbuddy_credits` 与 `credits_status`。
- 缺失数值保持未知；本机数据库统计仅代表已用积分，不等同于账户账单。

## 使用方法

1. 自测环境变量凭据（仅输出脱敏摘要）：

```powershell
node tools/mcp-credits/check.mjs
```

2. 一键写入本机 `mcp.json`（自动配置 `WORKBUDDY_*` 环境变量透传）、绑定设置并做只读探测：

```powershell
node tools/mcp-credits/connect.mjs --workbuddy 300
```

参考模板见 [mcp.example.json](mcp.example.json)。
