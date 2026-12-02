import { useRef, useState } from 'react';
import { LAUNCH_TOOLS, type LaunchMode, type LaunchTool } from '../../../core/agent-launch-contract';
import { launchAgent } from '../../api';
import { AgentIcon } from '../cluster/AgentIcon';

const messages: Record<LaunchMode, string> = {
  vscode: '已请求打开 VS Code 扩展面板',
  desktop: '已请求打开桌面版',
  terminal: '已请求打开终端',
};

export function AgentLaunch({ tool, placement }: { tool: LaunchTool; placement: 'rail' | 'reset' | 'reward' }) {
  const name = LAUNCH_TOOLS[tool];
  const label = `启动 ${name}`;
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);

  const launch = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFeedback(null);
    try {
      const { mode } = await launchAgent(tool);
      setFeedback({ text: messages[mode] });
    } catch (cause) {
      setFeedback({ text: cause instanceof TypeError ? '无法连接本机启动服务' : cause instanceof Error ? cause.message : '启动失败', error: true });
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  return <div className={`agent-launch agent-launch--${placement}${placement === 'rail' ? ' agent-detail__panel' : ''}`}>
    <button type="button" className="agent-launch__button" data-tool={tool} aria-label={label} title={label}
      aria-busy={pending} disabled={pending} onClick={(event) => { if (event.detail <= 1) void launch(); }}>
      <AgentIcon id={tool} name={name} />
    </button>
    <p className="agent-launch__feedback" role="status" data-error={feedback?.error}>{pending ? '正在启动…' : feedback?.text}</p>
  </div>;
}
