import { createToolProviders } from './tool-agents.js';
// provider 注册表：
// - codex（app-server 实时 + rollout 兜底）、claude-code（按设置路由 + 本地 token 统计）、
//   zcode（BigModel/Z.ai coding-plan + 重置权益）、workbuddy（直连/MCP/本机积分）、
//   antigravity（agy CLI）、deepseek-harness / hermes（多服务商配置）。
// - AGENTDASH_SCENARIO 设定全局场景（如 normal/auth）或按 agent 指定（如 codex=stale）时回退 mock 供联调与演示；
//   某家不可用则依赖 manual 回退——坏一个不拖垮整体。
import type { AppSettings, UsageProvider } from '../types.js';
import { createMockProviders, parseMockScenarios } from './mock.js';
import { createCodexProvider } from './codex.js';
import { createAntigravityProvider } from './antigravity.js';
import { createClaudeProvider } from './claude-code.js';
import { createZcodeProvider } from './zcode.js';
import { createCreditsProvider } from '../credits/credits-provider.js';
import { resolveCredits } from '../credits/config.js';
import { CREDIT_AGENT_IDS } from '../credits/types.js';
import { defaultSettings } from '../config.js';
import type { BaselineStore } from '../credits/baseline.js';

export interface ProviderOptions {
  /** 读取积分配置；缺省视为未配置，积分卡显示本机记录 */
  credits?: () => AppSettings;
  /** mcp.json 路径 */
  mcpPath?: string | null;
  /** 积分基线存储；缺省时只报累计值 */
  baselines?: BaselineStore;
}

export function createProviders(env: NodeJS.ProcessEnv = process.env, options: ProviderOptions = {}): UsageProvider[] {
  const { global: globalScenario, perAgent } = parseMockScenarios(env['AGENTDASH_SCENARIO']);
  const mock = createMockProviders(env);
  const readCredits = (): ReturnType<typeof resolveCredits> =>
    resolveCredits(options.credits?.() ?? defaultSettings(), options.mcpPath ?? null);
  const real = new Map<string, () => UsageProvider>([
    ['codex', () => createCodexProvider()],
    ['claude-code', () => createClaudeProvider()],
    ['zcode', () => createZcodeProvider()],
    ...CREDIT_AGENT_IDS.map((id): [string, () => UsageProvider] => [id, () => createCreditsProvider(id, {
      servers: () => readCredits().servers,
      config: () => readCredits().config,
    }, { baselines: options.baselines })]),
  ]);
  const base = mock.map((provider) => {
    if (globalScenario !== null || perAgent.has(provider.id)) return provider;
    return real.get(provider.id)?.() ?? provider;
  });
  // 全局模拟模式用于纯演示与脱敏截图，不再探测本机真实 Antigravity / DSH / Hermes 工具。
  if (globalScenario !== null) return base;
  return [...base, createAntigravityProvider(), ...createToolProviders()];
}

/** agent 显示名（manual-only agent 也用这里统一命名） */
export const AGENT_LABELS: Record<string, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  zcode: 'Z Code',
  workbuddy: 'WorkBuddy',
};
