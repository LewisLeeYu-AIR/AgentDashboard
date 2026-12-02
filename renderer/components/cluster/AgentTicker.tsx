import {
  Children,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { computeTickerLayout, type TickerLayout } from '../../lib/ticker-layout';

interface AgentTickerProps {
  onOpenCopy?: (index: number, source: HTMLElement) => void;
  /** 真实仪表卡（由调用方渲染好的 <AgentPod key=.../>） */
  children: ReactNode;
}

const RESUME_DELAY_MS = 2000;
const SCROLL_NAMES = 'ticker-scroll';
const SCRUB_MAX = 1000;

type PauseReason = 'hover' | 'focus' | 'scrub';

/** 读取 prefers-reduced-motion；无 window（SSR / node 测试）时视为「不可动画」 */
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * 仪表横向滚动带外壳（docs/07 方案）。
 *
 * - reduced-motion / 无 window：原样渲染静态 .pod-grid，零副本、零动画。
 * - 其余：一条 flex 轨道（真实卡 + inert 视觉副本）匀速左移，
 *   鼠标/键盘进入即暂停、离开延迟 2s 恢复；下方一根独立移动条整体平移，
 *   可抓住整条拖动定位。滚动只发生在容器层，不改动任何卡片内部语义。
 */
export function AgentTicker({ children, onOpenCopy }: AgentTickerProps) {
  const [enabled, setEnabled] = useState<boolean>(() => !prefersReducedMotion());
  const cards = Children.toArray(children);

  // 主题/系统设置可能在运行期变化：跟随 reduced-motion 媒体查询切换形态
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setEnabled(!mq.matches);
    onChange();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  if (!enabled || cards.length === 0) {
    // 回退 / SSR / 静态形态：保持与接入前完全一致的 DOM 与响应式
    return <div className="pod-grid" aria-live="off">{cards}</div>;
  }

  return <AnimatedTicker cards={cards} onOpenCopy={onOpenCopy} />;
}

type ScrollAnimation = Animation & { animationName?: string };

function AnimatedTicker({ cards, onOpenCopy }: { cards: ReactNode[]; onOpenCopy: AgentTickerProps['onOpenCopy'] }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);
  const dragRef = useRef<{ startX: number; startProgress: number; travel: number } | null>(null);
  const layoutRef = useRef<TickerLayout | null>(null);
  const resumeTimer = useRef<number | null>(null);
  const pauseReasons = useRef<Record<PauseReason, boolean>>({ hover: false, focus: false, scrub: false });

  const [copies, setCopies] = useState(0);
  const [ready, setReady] = useState(false);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const sync = () => rootRef.current?.toggleAttribute('data-background', !document.hasFocus());
    sync();
    window.addEventListener('blur', sync);
    window.addEventListener('focus', sync);
    return () => { window.removeEventListener('blur', sync); window.removeEventListener('focus', sync); };
  }, []);

  const cardCount = cards.length;

  /** 量测视口/卡片并写入 --ticker-* 变量；返回本次布局 */
  const measure = useCallback((): TickerLayout | null => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track) return null;
    const card = viewport.querySelector<HTMLElement>('.agent-pod');
    if (!card) return null;
    const viewportWidth = viewport.clientWidth;
    const cardWidth = card.offsetWidth;
    const gapRaw = window.getComputedStyle(track).columnGap;
    const gap = Number.parseFloat(gapRaw) || 24;
    const layout = computeTickerLayout(viewportWidth, cardWidth, gap, cardCount);
    if (layout.shift <= 0) return null;
    track.style.setProperty('--ticker-shift', `${layout.shift}px`);
    track.style.setProperty('--ticker-duration', `${layout.durationSeconds}s`);
    layoutRef.current = layout;
    setCopies(layout.copies);
    return layout;
  }, [cardCount]);

  // 先量测并写入变量，待 DOM 应用后再挂动画类，避免边跑边改 keyframes 变量不重算
  useLayoutEffect(() => {
    measure();
    setReady(true);
  }, [measure]);

  // 视口尺寸变化时重新量测；先摘掉动画类，下一帧再挂回以强制重算
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const observer = new ResizeObserver(() => {
      setReady(false);
      measure();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setReady(true));
    });
    observer.observe(viewport);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [measure]);

  /** 取出轨道上的 ticker-scroll CSSAnimation */
  const getScrollAnimation = useCallback((): ScrollAnimation | null => {
    const track = trackRef.current;
    if (!track) return null;
    return track.getAnimations()
      .find((item) => (item as ScrollAnimation).animationName === SCROLL_NAMES) as ScrollAnimation ?? null;
  }, []);

  /** 当前动画在一个循环周期内的相位 [0,1) */
  const getPhase = useCallback((): number => {
    const anim = getScrollAnimation();
    const layout = layoutRef.current;
    if (!anim || !layout) return 0;
    const durationMs = layout.durationSeconds * 1000;
    if (durationMs <= 0) return 0;
    const current = typeof anim.currentTime === 'number' ? anim.currentTime : 0;
    return (((current % durationMs) + durationMs) % durationMs) / durationMs;
  }, [getScrollAnimation]);

  /** 移动条可平移的行程（轨道宽 - 条宽） */
  const getTravel = useCallback((): number => {
    const rail = railRef.current;
    const bar = barRef.current;
    if (!rail || !bar) return 0;
    return Math.max(0, rail.clientWidth - bar.offsetWidth);
  }, []);

  /** 直接把移动条整体平移到相位 p，并同步读屏值（不触发 React 重渲染） */
  const paintBar = useCallback((phase: number) => {
    const bar = barRef.current;
    if (!bar) return;
    bar.style.transform = `translate3d(${(phase * getTravel()).toFixed(2)}px, 0, 0)`;
    bar.setAttribute('aria-valuenow', String(Math.round(phase * SCRUB_MAX)));
  }, [getTravel]);

  // 移动条实时跟随播放头：直接改 DOM，避免每帧重建整叠玻璃卡。
  // 暂停（hover/focus/scrub/设置浮层打开）时相位恒定，跳过重绘；恢复时下一帧自动跟上。
  useEffect(() => {
    if (!ready || paused) return;
    let raf = 0;
    const tick = () => {
      if (!scrubbingRef.current && !document.documentElement.classList.contains('is-settings-open')) {
        paintBar(getPhase());
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [ready, paused, getPhase, paintBar]);

  /** 同步暂停状态：hover / focus / scrub 任一占用即暂停，否则延迟 2s 恢复 */
  const syncPause = useCallback((reason: PauseReason, active: boolean) => {
    if (resumeTimer.current !== null) {
      window.clearTimeout(resumeTimer.current);
      resumeTimer.current = null;
    }
    pauseReasons.current[reason] = active;
    const anyActive = Object.values(pauseReasons.current).some(Boolean);
    if (anyActive) {
      setPaused(true);
    } else {
      resumeTimer.current = window.setTimeout(() => {
        resumeTimer.current = null;
        setPaused(false);
      }, RESUME_DELAY_MS);
    }
  }, []);

  useEffect(() => () => {
    if (resumeTimer.current !== null) window.clearTimeout(resumeTimer.current);
  }, []);

  /** 暂停态下把聚焦卡平滑滚入视野：调整 animation.currentTime（轨道带是周期性的） */
  const bringIntoView = useCallback((target: EventTarget | null) => {
    const viewport = viewportRef.current;
    const layout = layoutRef.current;
    const anim = getScrollAnimation();
    if (!viewport || !layout || !anim || !(target instanceof Element)) return;
    const cell = target.closest<HTMLElement>('.ticker__cell');
    if (!cell) return;
    const current = typeof anim.currentTime === 'number' ? anim.currentTime : 0;
    const durationMs = layout.durationSeconds * 1000;
    if (!durationMs || !layout.shift) return;

    const inset = 16;
    const desired = cell.offsetLeft - inset;
    const iteration = Math.floor(current / durationMs);
    const currentX = (current % durationMs) / durationMs * layout.shift;
    let targetX = desired + Math.round((currentX - desired) / layout.shift) * layout.shift;
    if (cell.offsetWidth + inset * 2 > viewport.clientWidth) {
      const centered = cell.offsetLeft + cell.offsetWidth / 2 - viewport.clientWidth / 2;
      targetX = centered + Math.round((currentX - centered) / layout.shift) * layout.shift;
    }
    const normalized = ((targetX % layout.shift) + layout.shift) % layout.shift;
    // 仅移动播放头；「暂停」由 is-paused 类的 animation-play-state 负责，
    // 不在这里调 anim.pause()，否则恢复时 CSS 类的 running 无法覆盖 WAAPI 的暂停态。
    anim.currentTime = iteration * durationMs + (normalized / layout.shift) * durationMs;
    // rAF 循环在暂停态已停转，seek 后主动重绘一次，移动条与轨道保持同相位
    paintBar(getPhase());
  }, [getScrollAnimation, getPhase, paintBar]);

  /** 把播放头 seek 到当前循环中的比例 */
  const seekToPhase = useCallback((phase: number) => {
    const anim = getScrollAnimation();
    const layout = layoutRef.current;
    if (!anim || !layout) return;
    const durationMs = layout.durationSeconds * 1000;
    if (durationMs <= 0) return;
    const current = typeof anim.currentTime === 'number' ? anim.currentTime : 0;
    const iteration = Math.floor(current / durationMs);
    anim.currentTime = iteration * durationMs + Math.min(1, Math.max(0, phase)) * durationMs;
  }, [getScrollAnimation]);

  const beginScrub = useCallback(() => {
    scrubbingRef.current = true;
    syncPause('scrub', true);
  }, [syncPause]);

  const endScrub = useCallback(() => {
    if (!scrubbingRef.current) return;
    scrubbingRef.current = false;
    dragRef.current = null;
    syncPause('scrub', false);
  }, [syncPause]);

  const onBarPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    beginScrub();
    dragRef.current = { startX: event.clientX, startProgress: getPhase(), travel: getTravel() };
  }, [beginScrub, getPhase, getTravel]);

  const onBarPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.travel <= 0) return;
    const phase = Math.min(1, Math.max(0, drag.startProgress + (event.clientX - drag.startX) / drag.travel));
    seekToPhase(phase);
    paintBar(phase);
  }, [seekToPhase, paintBar]);

  const onBarKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const { key } = event;
    const KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];
    if (!KEYS.includes(key)) return;
    event.preventDefault();
    beginScrub();
    let phase: number;
    if (key === 'Home') phase = 0;
    else if (key === 'End') phase = 1;
    else {
      const step = key === 'PageUp' || key === 'PageDown' ? 0.1 : 0.02;
      const dir = ['ArrowRight', 'ArrowUp', 'PageUp'].includes(key) ? 1 : -1;
      phase = Math.min(1, Math.max(0, getPhase() + dir * step));
    }
    seekToPhase(phase);
    paintBar(phase);
  }, [beginScrub, getPhase, seekToPhase, paintBar]);

  const onBarKeyUp = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) endScrub();
  }, [endScrub]);

  const onFocusCapture = useCallback((event: FocusEvent<HTMLDivElement>) => {
    syncPause('focus', true);
    bringIntoView(event.target);
  }, [syncPause, bringIntoView]);

  const onBlurCapture = useCallback((event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (!next || !rootRef.current?.contains(next)) syncPause('focus', false);
  }, [syncPause]);

  return (
    <div className="ticker-shell">
      <div
        ref={rootRef}
        className={`ticker ${ready ? 'is-ready' : ''} ${paused ? 'is-paused' : ''}`}
        aria-live="off"
        onMouseEnter={() => syncPause('hover', true)}
        onMouseLeave={() => syncPause('hover', false)}
        onFocusCapture={onFocusCapture}
        onBlurCapture={onBlurCapture}
      >
        <div className="ticker__viewport" ref={viewportRef}>
          <div className="ticker__track" ref={trackRef}>
            {cards.map((card, index) => (
              <div className="ticker__cell" key={`real-${index}`}>{card}</div>
            ))}
            {Array.from({ length: copies }, (_, copyIndex) => (
              <div className="ticker__cell" key={`copy-${copyIndex}`} aria-hidden="true">
                <div inert>{cards[copyIndex % cardCount]}</div>
                {onOpenCopy && <button type="button" className="ticker__copy-open" tabIndex={-1}
                  onClick={event => onOpenCopy(copyIndex % cardCount, event.currentTarget.parentElement!)} />}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="ticker__scrub">
        <div className="ticker__scrub-rail" ref={railRef}>
          <div
            ref={barRef}
            className="ticker__scrub-bar"
            role="slider"
            tabIndex={0}
            aria-label="仪表浏览位置"
            aria-valuemin={0}
            aria-valuemax={SCRUB_MAX}
            aria-valuenow={0}
            onPointerDown={onBarPointerDown}
            onPointerMove={onBarPointerMove}
            onPointerUp={endScrub}
            onPointerCancel={endScrub}
            onKeyDown={onBarKeyDown}
            onKeyUp={onBarKeyUp}
            onBlur={endScrub}
          />
        </div>
      </div>
    </div>
  );
}
