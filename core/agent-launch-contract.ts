export const LAUNCH_TOOLS = {
  'claude-code': 'Claude Code',
  'deepseek-harness': 'DeepSeek Harness',
  hermes: 'Hermes',
  zcode: 'Z Code',
  codex: 'Codex',
  workbuddy: 'WorkBuddy',
  antigravity: 'Antigravity',
} as const;

export type LaunchTool = keyof typeof LAUNCH_TOOLS;
export type LaunchMode = 'vscode' | 'desktop' | 'terminal';
export type LaunchResult = { mode: LaunchMode } | { error: string };

export function isLaunchTool(value: unknown): value is LaunchTool {
  return typeof value === 'string' && Object.hasOwn(LAUNCH_TOOLS, value);
}

export function isLaunchMode(value: unknown): value is LaunchMode {
  return value === 'vscode' || value === 'desktop' || value === 'terminal';
}
