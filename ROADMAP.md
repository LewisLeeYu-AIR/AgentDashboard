# Roadmap

本文件记录 AgentDashboard 的公开发布进度与后续规划。

## v0.1.0（首个公开版本 · Windows 源码运行版）

### 已完成
- **核心架构与本机服务**：基于 `127.0.0.1` 的同源 HTTP 服务、TTL + 单飞 + 分级退避聚合、配置损坏留底保护、7 天/90 天历史记录。
- **7 大内置 AI Agent 通道**：Claude Code、Codex、Z Code、WorkBuddy、Antigravity、DeepSeek Harness、Hermes（只读采集，真假来源与健康态明确区分）。
- **自定义额度来源**：设置页可视化接入 New API、Sub2API 与自定义 JSON GET 端点，支持测试查询与独立卡片展示。
- **Token 计量与规则换算**：Codex / Z Code 增量原子账本（90 天保留、去重与隔离问题标注）、90 天热力图、CLI 统计与显式规则换算工具。
- **桌面与双端界面**：液体玻璃卡包首页、横向滚动总览、Agent 详情弹出窗、浅/深双主题、系统托盘、单实例锁、Windows 本机工具一键启动。
- **安全基线**：移除 HTTP MCP 命令写入入口、写端点 JSON/同源校验、`${VAR}` 环境变量白名单、外部子进程环境变量剥离、严格 CSP 与安全响应头、默认关闭外部资讯源、透明只读清单（`SECURITY.md`）。
- **自动化验证**：Vitest 单测与集成测试、三目标 TypeScript 类型检查与构建、GitHub Actions Windows（Node 22 / 24）CI。

### 待社区实机验证
- New API / Sub2API 真实第三方实例适配反馈
- 小米 MiMo Token Plan 真实账户验证
- Z Code 团队套餐 / Start Plan 与 Kimi 异常响应细节核对
- 5 小时 / 24 小时长期驻留轮询稳定性观察

## v0.1.1（补丁 · 首次下载体验）

### 已完成
- **Electron 首次下载提示**：二进制缺失时说明正在下载的内容与换镜像的方法；下载失败时给出中文原因及 `ELECTRON_MIRROR` / `ELECTRON_GET_USE_PROXY` 两种设置方式，依赖未安装时提示先执行 `npm install`。
- **README 下载与代理说明**：中英文补充实测可用的镜像示例，并标明各开关适用的 Node 版本。

## v0.2.0 规划方向

- **Windows 预打包安装包与 GitHub Releases**：引入打包流水线（免安装便携包 / 安装程序），并完善原生依赖 `@napi-rs/keyring` 打包验证。
- **跨平台支持（macOS / Linux）**：补齐 macOS 托盘模板图、非 Windows 配置目录约定、本机应用启动器与 POSIX 窗口体验。
- **界面国际化（i18n）**：提供英文 UI 切换，改善非中文开发者体验。
- **更多内置 Provider 与 Token 计量统一**：将 Claude Code 等本机日志统计逐步统一至 `token-meter` 账本。
