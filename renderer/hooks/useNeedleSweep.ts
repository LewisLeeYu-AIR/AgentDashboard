import { useEffect, useRef, useState } from 'react';
import { SWEEP_MARKS, useStartupSelfTest, type BootPhase } from './useStartupSelfTest';

export interface NeedleSweep {
  phase: BootPhase;
  /** 仅冷启动完整自检期间为真（指示灯闪烁 / 卡片扫光）；刷新扫针不触发 */
  selfTesting: boolean;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * 单次「0 → 满量程 → 回落到真实读数」的指针扫针。
 * trigger 每次变化重播完整序列，首次挂载不播（交给冷启动自检）。
 * 复用 DialShell 既有的 lamps / sweep / hold / settle / done 阶段语义：
 * lamps 令指针以 0 时长瞬间归零，sweep 扫到满，settle 回落到当前读数。
 */
function useRefreshSweep(trigger: number, enabled: boolean): BootPhase {
  const [phase, setPhase] = useState<BootPhase>('done');
  const lastTrigger = useRef(trigger);

  useEffect(() => {
    if (!enabled) {
      lastTrigger.current = trigger;
      setPhase('done');
      return;
    }
    // 只在 trigger 真正变化时重播；首帧与 StrictMode 的二次挂载都不播。
    if (lastTrigger.current === trigger) return;
    lastTrigger.current = trigger;
    if (prefersReducedMotion()) {
      setPhase('done');
      return;
    }
    setPhase('lamps');
    const timers = [
      window.setTimeout(() => setPhase('sweep'), SWEEP_MARKS.sweep),
      window.setTimeout(() => setPhase('hold'), SWEEP_MARKS.hold),
      window.setTimeout(() => setPhase('settle'), SWEEP_MARKS.settle),
      window.setTimeout(() => setPhase('done'), SWEEP_MARKS.done),
    ];
    return () => timers.forEach(window.clearTimeout);
  }, [enabled, trigger]);

  return enabled ? phase : 'done';
}

/**
 * 每次进入详情页（含从卡包重进）时 +1，作为扫针重播触发器。
 * 冷启动自检是一次性的（played ref），进入详情必须自带触发源，否则托盘常驻、
 * React 不重挂载时再次打开详情看不到扫针。
 */
function useDetailEntryToken(detailId: string | null): number {
  const [token, setToken] = useState(0);
  const previous = useRef<string | null>(null);
  useEffect(() => {
    if (detailId !== null && detailId !== previous.current) setToken((value) => value + 1);
    previous.current = detailId;
  }, [detailId]);
  return token;
}

/**
 * 把冷启动自检与「手动刷新成功 / 窗口重新可见 / 进入详情页」的扫针合成单一 phase：
 * - 冷启动：完整自检（指针 + 指示灯 + 卡片扫光）
 * - 刷新 / 重显 / 进入详情：只重播指针，复用同一组 phase，不触发自检外观
 * 扫针优先级更高，期间覆盖冷启动序列；两者结束后回到稳态。
 */
export function useNeedleSweep(
  runtimeId: string | null,
  refreshToken: number,
  enabled = true,
  detailId: string | null = null,
): NeedleSweep {
  const bootPhase = useStartupSelfTest(runtimeId, enabled);
  const entryToken = useDetailEntryToken(detailId);
  const [revealToken, setRevealToken] = useState(0);

  // 托盘常驻时窗口 hide → show 会触发 visibilitychange；首帧可见不算重显。
  useEffect(() => {
    let wasHidden = document.visibilityState === 'hidden';
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasHidden = true;
        return;
      }
      if (!wasHidden) return;
      wasHidden = false;
      setRevealToken((token) => token + 1);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  const refreshPhase = useRefreshSweep(refreshToken + revealToken + entryToken, enabled);
  const refreshing = refreshPhase !== 'done';

  return {
    phase: refreshing ? refreshPhase : bootPhase,
    selfTesting: !refreshing && bootPhase !== 'done',
  };
}
