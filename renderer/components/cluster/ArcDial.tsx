import type { Freshness, Health, Metric } from '../../../core/types';
import type { BootPhase } from '../../hooks/useStartupSelfTest';
import { DialShell } from './DialShell';

interface ArcDialProps {
  metric: Metric;
  health: Health;
  freshness: Freshness;
  now: number;
  bootPhase: BootPhase;
}

export function ArcDial(props: ArcDialProps) {
  return <DialShell {...props} mode="arc" />;
}
