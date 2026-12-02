import type { AbsoluteMetric, Freshness, Health } from '../../../core/types';
import type { BootPhase } from '../../hooks/useStartupSelfTest';
import { DialShell } from './DialShell';

interface BalanceDialProps {
  metric: AbsoluteMetric;
  health: Health;
  freshness: Freshness;
  now: number;
  bootPhase: BootPhase;
}

export function BalanceDial(props: BalanceDialProps) {
  return <DialShell {...props} mode="balance" />;
}
