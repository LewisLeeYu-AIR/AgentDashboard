# AgentDashboard

**简体中文** | [English](README.en.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6.svg)](#环境要求与快速启动)
[![Node.js >= 22.15](https://img.shields.io/badge/Node.js-%3E%3D22.15-339933.svg)](#环境要求与快速启动)

本机运行的 AI Coding Agent 额度、积分与 Token 用量桌面仪表盘，提供 Electron 无边框悬浮卡包桌面端与本机浏览器双形态。

> **核心原则**：对外部 AI 工具的配置、数据库与系统钥匙串**严格只读**；真实读数、手动录入与演示数据有明确来源标识；未知或缺失状态永不显示为零额度；额度、报告 Token 用量、规则换算值与估算值分开展示（术语见 [CONTEXT.md](CONTEXT.md)）。

---

## 界面预览（模拟演示数据）

以下截图通过 `AGENTDASH_SCENARIO=normal` 在隔离环境下使用纯模拟数据生成，不含任何真实账户信息。

| 深色主题 · 卡包首页 | 浅色主题 · 卡包首页 |
| :---: | :---: |
| ![卡包首页深色主题](docs/screenshots/wallet-dark.webp) | ![卡包首页浅色主题](docs/screenshots/wallet-light.webp) |

| 深色主题 · 机械表盘总览 | 浅色主题 · 机械表盘总览 |
| :---: | :---: |
| ![总览页深色主题](docs/screenshots/overview-dark.webp) | ![总览页浅色主题](docs/screenshots/overview-light.webp) |

---

## 支持的工具与通道矩阵

| 工具 / 来源 | 读取内容 | 验证状态 |
| --- | --- | --- |
| **Claude Code** | 按 `~/.claude/settings.json` 自动路由 DeepSeek 余额 / Kimi 5h+月 / 智谱 Coding Plan 5h+周或余额；本机 JSONL Token 统计 | DeepSeek / 智谱 / Kimi 正常读数已实机验证；Kimi 异常拒绝形态为单测覆盖 |
| **Codex** | 主通道 `codex app-server` 实时 5h/周额度与重置权益；`${CODEX_HOME}` rollout 兜底与 90 天 Token 账本 | 已实机验证 |
| **Z Code** | 个人 Coding Plan 5h/周额度、只读重置卡次数与到期日、90 天本机 Token 账本（兼容 `enc:v1` 与系统钥匙串 `enc:v2:os`） | 个人 Coding Plan 已实机验证；团队套餐 / Start Plan 暂未接入 |
| **WorkBuddy** | 官方直连积分余额与每日领取状态（`0/1` 或 `1/1`）、可选本地 MCP 扩展、本机只读 SQLite 积分统计与 90 天点阵 | 已实机验证 |
| **Antigravity** | 调用本机 `agy` CLI（`>= 1.1.11`）读取各模型组 5h 与每周额度及重置时间 | 已实机验证 |
| **DeepSeek Harness** | 按 `${DSH_HOME}` 服务商配置独立拆卡，读取 DeepSeek 账号余额与本机会话用量 | 账号余额已实机验证 |
| **Hermes** | 按 `${HERMES_HOME}` 服务商配置独立拆卡，支持 DeepSeek、小米 MiMo 官方余额与本机用量 | DeepSeek / MiMo 按量已实机验证；MiMo Token Plan 仅单测覆盖 |
| **自定义额度来源** | New API、Sub2API、自定义 JSON GET 映射（最多 12 个独立卡片，凭据经 `AGENTDASH_QUOTA_*` 注入） | 模拟上游与单测全覆盖；真实第三方实例欢迎社区反馈 |

各通道详细降级策略与字段映射见 [Provider 能力矩阵](docs/providers/capability.md) 与 [查询通道说明](docs/query-channels.md)。

---

## 环境要求与快速启动

### 前置环境
- **操作系统**：Windows 10 / Windows 11（首版面向 Windows 源码运行；macOS / Linux 跨平台与预打包安装包见 [ROADMAP.md](ROADMAP.md)）
- **Node.js**：`>= 22.15.0`（推荐 22 LTS 或 24 LTS，代码与测试使用内置 `node:sqlite` 与 `zlib.zstdDecompressSync`）

### 安装并启动

```powershell
git clone https://github.com/LewisLeeYu-AIR/AgentDashboard.git
cd AgentDashboard
npm install

# 桌面端（构建并启动 Electron 悬浮卡包 + 系统托盘）
npm start

# 或浏览器模式（构建并启动本机 HTTP 服务，默认 http://127.0.0.1:8642）
npm run serve
```

实际监听端口写入 `%APPDATA%/AgentDashboard/runtime.json`（可通过 `AGENTDASH_PORT` 覆盖，被占用时自动回退随机端口）。显示方式、启动方式、关闭偏好、阈值与 Token 统计周期均可在设置页修改。

> **Electron 首次下载提示**：Electron 45 不在 `npm install` 阶段自动下载二进制；首次执行 `npm start` 或 `npm run shortcut` 时会自动按需下载（已下载后只做本地校验，不再联网）。下载来自 GitHub Releases；开始下载与下载失败时终端都会给出提示，可任选一种方式设置后重试：
>
> ```powershell
> # 1) 使用镜像（下载内容仍按 electron 包内置的 checksums.json 校验）
> $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
>
> # 2) 已配置 HTTP_PROXY / HTTPS_PROXY 代理时，让下载走代理
> $env:ELECTRON_GET_USE_PROXY = "true"   # Node 22.21+ / 24 也可改设 NODE_USE_ENV_PROXY=1
>
> npm run install:electron
> ```

### 纯模拟演示模式（不读取本机任何真实工具）

```powershell
$env:AGENTDASH_DATA_DIR = "$env:TEMP\agentdash-demo"
$env:AGENTDASH_SCENARIO = "normal"   # 可选：normal | stale | auth | unreachable | no-data | expired
npm run serve
```

### 创建 Windows 快捷方式

```powershell
npm run shortcut             # 创建桌面快捷方式
npm run shortcut:start-menu  # 创建开始菜单快捷方式
```

> 注：未打包源码模式下，开机自启与快捷方式会指向仓库内的 `node_modules/electron/dist/electron.exe`；若移动仓库目录，请重新生成快捷方式并重新打开一次应用刷新自启项。

---

## 核心功能说明

### 1. 从详情页一键启动本机工具（Windows）
打开任意内置工具的详情页，点击工具图标即可发起本机启动：
- **Claude Code**：优先打开 VS Code 扩展面板，否则回退 `claude` CLI。
- **DeepSeek Harness / Z Code / Codex / Antigravity**：优先打开已注册桌面应用，找不到桌面入口时打开对应 CLI 终端。
- **Hermes**：在终端运行 `hermes chat`（从用户主目录启动）。
- **WorkBuddy**：启动入口位于「每日积分领取」卡内，打开桌面版。

### 2. Codex / Z Code Token 统计与显式换算

```powershell
npm run tokens -- --agent codex --period day
npm run tokens -- --agent zcode --period calendar-week --format json
npm run tokens -- --agent zcode --period rolling-5h --provider account:bigmodel-individual-coding-plan
```

- 默认统计时区为 `Asia/Shanghai`，可通过 CLI `--timezone` 或 HTTP `GET /api/tokens?timezone=...` 覆盖。
- 支持周期：`day`、`calendar-week`、`rolling-5h`、`last-7-days`（及 HTTP 31 天内自定义 `from`/`to`）。
- 计量账本保存在 `%APPDATA%/AgentDashboard/token-meter/ledger.json`，保留最近 90 天及必要基线，仅存规范化数值与匿名哈希身份，不复制原始对话或凭据。缓存与推理是输入、输出分项，不重复加入总数。
- 显式规则换算示例（基于公开规则或真实上限，不凭空反推）：

```powershell
npm run tokens:convert -- docs/examples/token-limit.json
```

详细算法与适用前提见 [Token 计量与额度估算方案](docs/05-Token计量与额度估算方案.md)。

### 3. 自定义额度来源与 WorkBuddy 可选 MCP 扩展
- **自定义额度来源**：在「设置 → 自定义额度来源」选择 New API、Sub2API 或自定义 JSON 模板，填写服务地址与 `AGENTDASH_QUOTA_*` 环境变量名，点击「测试查询」核对后再启用卡片。详见 [自定义额度来源说明](docs/query-channels.md#自定义额度来源)。
- **WorkBuddy 凭据**：设置 `WORKBUDDY_TOKEN` 或 `WORKBUDDY_COOKIE` 即可启用官方直连；如需显式通过 MCP 扩展接入，运行 `node tools/mcp-credits/connect.mjs` 写入本机 `mcp.json`（见 [tools/mcp-credits/README.md](tools/mcp-credits/README.md)）。
- **详情页「Agent 动态」（默认关闭）**：默认不发起任何资讯外联；如需启用，请在启动前显式设置合法 `https://` 端点环境变量 `AGENTDASH_NEWS_MCP_URL`。
- 全部可选环境变量见 [.env.example](.env.example)。

---

## 数据目录与安全透明说明

- **核心数据目录**：`%APPDATA%/AgentDashboard/`（设置 `AGENTDASH_DATA_DIR` 可整体重定向，并同步隔离 Electron `userData` 与单实例锁）。
- **安全边界**：服务仅监听 `127.0.0.1`、不开 CORS、写接口统一校验 `application/json` 与同源头、不提供 HTTP 修改可执行命令的入口、静态页面启用严格 CSP、外部 CLI 子进程自动剥离仪表盘专用环境变量。
- **本机只读路径、系统钥匙串与固定外联域名完整清单**，见 [SECURITY.md](SECURITY.md)。

---

## 开发、测试与验证

```powershell
npm run typecheck    # core / web / shell 三目标类型检查
npm test             # Vitest 单元测试与集成测试
npm run build        # 构建前端静态产物（dist/web）
npm run build:core   # 构建核心服务（dist/core）
npm run build:app    # 构建 Electron 主进程（dist/shell + dist/core）
```

其他辅助命令：
- `npm run probe` / `npm run probe:antigravity`：只读环境结构探针（不输出凭据值）。
- `npm run test:glass-animation`：可选液体玻璃动画视觉回归脚本（需额外安装 Python `playwright` 与 `pillow`）。

贡献流程与领域约束见 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

## 免责声明与许可证

- **非官方工具声明**：本项目为独立的开源社区工具，与 Anthropic、OpenAI、智谱 / Z.ai、Tencent / WorkBuddy、Google / Antigravity、DeepSeek、Nous Research / Hermes、小米 MiMo 等任何厂商均无官方关联或背书。所有第三方产品名称、品牌标志与商标均归各自原权利人所有，不在本项目 MIT 开源代码授权范围内。
- **许可证**：本项目源代码基于 [MIT License](LICENSE) 开源。
