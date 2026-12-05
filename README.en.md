# AgentDashboard

[简体中文](README.md) | **English**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6.svg)](#quick-start)
[![Node.js >= 22.15](https://img.shields.io/badge/Node.js-%3E%3D22.15-339933.svg)](#quick-start)

A local-first desktop and browser dashboard for monitoring quotas, credits, and reported token usage across local AI coding agents.

> **Language note**: The application UI and detailed design docs under `docs/` are currently in Simplified Chinese (`zh-CN`). English UI localization (i18n) is planned for `v0.2.0` (see [ROADMAP.md](ROADMAP.md)).
>
> **Core invariants**: Strictly read-only access to external tool configs, databases, and keyrings; clear separation of live API readings, manual entries, and demo data; missing/unknown data is never rendered as `0`; quotas, reported tokens, rule-converted values, and estimates are never conflated.

---

## Preview (Mock Demo Data)

Screenshots below were captured with `AGENTDASH_SCENARIO=normal` in an isolated data directory using synthetic demo data only.

| Dark Theme · Wallet Deck | Light Theme · Wallet Deck |
| :---: | :---: |
| ![Wallet Deck Dark](docs/screenshots/wallet-dark.webp) | ![Wallet Deck Light](docs/screenshots/wallet-light.webp) |

| Dark Theme · Gauge Overview | Light Theme · Gauge Overview |
| :---: | :---: |
| ![Overview Dark](docs/screenshots/overview-dark.webp) | ![Overview Light](docs/screenshots/overview-light.webp) |

---

## Supported Tools & Sources

| Tool / Source | Capabilities | Verification Status |
| --- | --- | --- |
| **Claude Code** | Auto-routes by `~/.claude/settings.json` (`DeepSeek` balance, `Kimi` 5h/monthly, `Zhipu` Coding Plan 5h/weekly or balance) + local JSONL token counter | Live-verified for DeepSeek / Zhipu / Kimi normal readings; Kimi auth-rejection shape unit-tested |
| **Codex** | Real-time `codex app-server` JSON-RPC (5h/weekly quotas + reset credits) with `${CODEX_HOME}` rollout fallback & 90-day local token ledger | Live-verified |
| **Z Code** | Personal Coding Plan 5h/weekly quotas, read-only reset card counts, 90-day token ledger (supports `enc:v1` & OS keyring `enc:v2:os`) | Live-verified for Personal Coding Plan; Team / Start plans not yet integrated |
| **WorkBuddy** | Direct API credit balance & daily check-in status (`0/1` or `1/1`), optional local MCP adapter, read-only SQLite fallback & 90-day heatmap | Live-verified |
| **Antigravity** | Calls local `agy` CLI (`>= 1.1.11`) in read-only `/usage` JSON mode for per-model-group 5h & weekly quotas | Live-verified |
| **DeepSeek Harness** | Per-provider cards from `${DSH_HOME}` with official DeepSeek account balance & local session usage | Account balance live-verified |
| **Hermes** | Per-provider cards from `${HERMES_HOME}` with official DeepSeek / Xiaomi MiMo balance & local usage | DeepSeek / MiMo pay-as-you-go live-verified; MiMo Token Plan unit-tested only |
| **Custom Quota Sources** | New API, Sub2API, and custom read-only JSON GET mapping (up to 12 cards; credentials injected via `AGENTDASH_QUOTA_*` env vars) | Mock-upstream & unit-tested; real third-party instance feedback welcome |

See [docs/providers/capability.md](docs/providers/capability.md) and [docs/query-channels.md](docs/query-channels.md) for details (in Chinese).

---

## Quick Start

### Prerequisites
- **OS**: Windows 10 / Windows 11 (initial source release targets Windows; macOS/Linux & packaged installers are planned for `v0.2.0`)
- **Node.js**: `>= 22.15.0` (22 LTS or 24 LTS recommended; uses built-in `node:sqlite` and `zlib.zstdDecompressSync`)

### Run from Source

```powershell
git clone https://github.com/LewisLeeYu-AIR/AgentDashboard.git
cd AgentDashboard
npm install

# Electron desktop app (frameless folder window + system tray)
npm start

# Local browser mode (default http://127.0.0.1:8642; actual port in runtime.json)
npm run serve
```

> **Note on Electron binary**: Electron 45 downloads its binary via `install-electron` rather than `npm install` postinstall. `npm start` and `npm run shortcut` run it automatically when needed (once installed it only re-checks locally and makes no network request). The binary comes from GitHub Releases; a hint is printed when the download starts and again if it fails, and either option below can be set before retrying:
>
> ```powershell
> # 1) Use a mirror (downloads are still verified against the checksums bundled in the electron package)
> $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
>
> # 2) Route the download through an existing HTTP_PROXY / HTTPS_PROXY proxy
> $env:ELECTRON_GET_USE_PROXY = "true"   # or NODE_USE_ENV_PROXY=1 on Node 22.21+ / 24
>
> npm run install:electron
> ```

### Try with Synthetic Demo Data (Zero Access to Local Accounts)

```powershell
$env:AGENTDASH_DATA_DIR = "$env:TEMP\agentdash-demo"
$env:AGENTDASH_SCENARIO = "normal"   # normal | stale | auth | unreachable | no-data | expired
npm run serve
```

### Useful CLI Scripts

```powershell
npm run tokens -- --agent codex --period day --timezone UTC
npm run tokens:convert -- docs/examples/token-limit.json
npm run shortcut             # Create Windows Desktop shortcut
npm run typecheck && npm test
```

All optional environment variables (including `AGENTDASH_DATA_DIR`, `AGENTDASH_PORT`, `AGENTDASH_QUOTA_*`, `AGENTDASH_NEWS_MCP_URL`, `WORKBUDDY_TOKEN`, `CODEX_HOME`, `DSH_HOME`, `HERMES_HOME`) are documented in [.env.example](.env.example).

---

## Security & Privacy

- **Loopback only**: Core HTTP binds strictly to `127.0.0.1` with no CORS, strict CSP (`script-src 'self'`, `frame-ancestors 'none'`), and JSON + same-origin guards on all mutating endpoints.
- **No HTTP command execution**: `mcp.json` cannot be modified over HTTP; `GET /api/credits/mcp` redacts any literal non-`${VAR}` values; MCP `${VAR}` expansion is restricted to `WORKBUDDY_*` and `AGENTDASH_*`; external CLI subprocesses scrub dashboard credentials from `env`.
- **Zero silent third-party telemetry**: The optional "Agent News" panel is disabled by default unless `AGENTDASH_NEWS_MCP_URL` is explicitly configured.
- For the complete transparency matrix of **local read-only file paths, OS keyring access, and fixed outbound HTTPS domains**, see [SECURITY.md](SECURITY.md).

---

## Disclaimer & License

- **Unofficial tool**: AgentDashboard is an independent open-source project and is not affiliated with or endorsed by Anthropic, OpenAI, Zhipu / Z.ai, Tencent / WorkBuddy, Google / Antigravity, DeepSeek, Nous Research / Hermes, or Xiaomi MiMo. All third-party product names, logos, and trademarks remain the property of their respective owners and are excluded from this project's MIT code license.
- **License**: Source code is licensed under the [MIT License](LICENSE).
