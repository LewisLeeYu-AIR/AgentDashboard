import { useEffect, useRef, useState } from 'react';

export type BootPhase = 'lamps' | 'sweep' | 'hold' | 'settle' | 'done';

/**
 * 扫针动画各阶段时长（ms）：冷启动自检与刷新扫针共用，
 * DialShell 据此设置 CSS 过渡时长。调速只改这里。
 */
export const SWEEP_TIMING = {
  zeroHold: 200,   // lamps：指针归零后停留
  sweep: 1100,     // sweep：0 → 满量程
  fullHold: 220,   // hold：满量程停留
  settle: 750,     // settle：满量程 → 真实读数
  settleTail: 100, // 落位后到 done 的缓冲
} as const;

/** 阶段切换时间点（相对动画开始，ms）。 */
const t = SWEEP_TIMING;
export const SWEEP_MARKS = {
  sweep: t.zeroHold,
  hold: t.zeroHold + t.sweep,
  settle: t.zeroHold + t.sweep + t.fullHold,
  done: t.zeroHold + t.sweep + t.fullHold + t.settle + t.settleTail,
} as const;

export function useStartupSelfTest(runtimeId: string | null, enabled = true): BootPhase {
  const [phase, setPhase] = useState<BootPhase>(enabled ? 'lamps' : 'done');
  const played = useRef(false);

  useEffect(() => {
    if (!enabled || played.current) {
      setPhase('done');
      return;
    }
    if (!runtimeId) return;

    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    let cancelled = false;
    let timers: number[] = [];
    const end = () => {
      timers.forEach(window.clearTimeout);
      setPhase('done');
    };
    const onMotionChange = () => { if (media.matches) end(); };

    // Wait until the effect commits so Strict Mode's setup/cleanup probe cannot consume the one shot.
    queueMicrotask(() => {
      if (cancelled) return;
      played.current = true;
      if (media.matches) {
        end();
        return;
      }
      setPhase('lamps');
      timers = [
        window.setTimeout(() => setPhase('sweep'), SWEEP_MARKS.sweep),
        window.setTimeout(() => setPhase('hold'), SWEEP_MARKS.hold),
        window.setTimeout(() => setPhase('settle'), SWEEP_MARKS.settle),
        window.setTimeout(() => setPhase('done'), SWEEP_MARKS.done),
      ];
      media.addEventListener('change', onMotionChange);
    });

    return () => {
      cancelled = true;
      timers.forEach(window.clearTimeout);
      media.removeEventListener('change', onMotionChange);
    };
  }, [enabled, runtimeId]);

  return enabled ? phase : 'done';
}
