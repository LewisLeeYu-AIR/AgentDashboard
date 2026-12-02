# 贡献指南（Contributing）

欢迎提交 Issue、文档改进、测试补充与功能 PR。

## 环境要求

- **操作系统**：Windows 11 / Windows 10（首版优先验证 Windows）
- **Node.js**：`>= 22.15.0`（推荐 22 LTS 或 24 LTS；核心与测试使用内置 `node:sqlite` 与 `zlib.zstdDecompressSync`）

## 目录结构

- `core/`：本地 HTTP 服务、Provider 适配器、归一化与聚合、Token 计量账本、积分调度
- `renderer/`：React 19 前端（卡包首页、总览页、Agent 详情页、设置页、浅/深双主题）
- `shell/`：Electron 主进程、无边框文件夹窗、详情弹出窗、托盘与单实例锁
- `tools/mcp-credits/`：可选 WorkBuddy MCP 扩展与本地接入脚本
- `scripts/`：只读环境探针、Token CLI、Windows 快捷方式脚本
- `docs/`：用户文档、查询通道说明、Token 计量方案与能力矩阵

> 代码注释中的 `docs/01` / `docs/02` / `docs/03` / `docs/07` 等章节标注指向未随仓库公开的内部设计文档，仅作溯源用途。

## 核心领域不变量（提交前必核对）

任何改动都须遵守以下原则：

1. **缺失永不冒充为零**：未知、未配置、认证失败或接口不可达必须如实显示未知/状态提示，不得落为 `0` 或拿旧成功值伪装正常。
2. **真假来源分离**：真实读数（`api`）、手动录入（`manual`）与模拟演示（`mock`）必须保留清晰标识，演示数据不得冒充真实账户额度。
3. **单位与周期守恒**：额度、报告用量（Token 账本）、规则换算值、估算值分开展示；自然日、自然周、套餐周与滚动 5 小时不可互换。
4. **只读与零明文落盘**：对外部 AI 工具配置、数据库与钥匙串严格只读；不在代码、测试、文档、日志或提交记录中写入真实凭据、Cookie、账号或本机隐私路径。
5. **本地安全边界**：HTTP 服务仅监听 `127.0.0.1`、不开启 CORS、不通过 HTTP 开放命令写入能力。

## 开发与验证流程

```powershell
npm ci
npm run typecheck
npm test
npm run build
npm run build:core
npm run build:app
```

隔离数据目录运行验证（不污染本机日常配置）：

```powershell
$env:AGENTDASH_DATA_DIR = "$env:TEMP\agentdash-dev"
$env:AGENTDASH_SCENARIO = "normal"   # 可选：纯模拟演示数据
npm run serve                        # 浏览器模式
# 或 npm start                       # Electron 桌面模式
```

可选的液体玻璃动画视觉回归测试（需额外安装 Python `playwright` 与 `pillow`）：

```powershell
npm run test:glass-animation
```

## 提交与 PR 规范

- Commit 信息推荐使用清晰前缀：`feat:`、`fix:`、`refactor:`、`docs:`、`test:`、`chore:`。
- 改动保持聚焦，不顺带修改无关文件或格式化无关代码。
- 涉及契约、安全边界或新增 Provider 时，请同步更新对应测试与 `README.md` / `docs/` 文档。
- 请在 PR 描述中写明**验证了什么**以及**哪些外部环境未实机验证**。
