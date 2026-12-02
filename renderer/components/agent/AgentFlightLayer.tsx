import { useEffect, useRef, type CSSProperties, type RefObject } from 'react';
import { AgentIcon } from '../cluster/AgentIcon';
import { agentAccent } from '../../lib/status';

export interface AgentFlight {
  agentId: string;
  agentName: string;
  labelHeight: number;
  source: DOMRectReadOnly;
}

interface AgentFlightLayerProps {
  flight: AgentFlight;
  target: RefObject<HTMLDivElement | null>;
  onFinish: (flight: AgentFlight) => void;
}

const FLIGHT_DURATION = 320;
const TILT_OFFSET = 0.38;

export function AgentFlightLayer({ flight, target, onFinish }: AgentFlightLayerProps) {
  const proxyRef = useRef<HTMLDivElement>(null);
  const { source, agentId, agentName, labelHeight } = flight;
  const geometry = {
    left: source.x, top: source.y, width: source.width, height: source.height,
    '--wallet-pitch': `${labelHeight}px`,
  } as CSSProperties;

  useEffect(() => {
    const proxy = proxyRef.current;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!proxy?.animate || media.matches) {
      onFinish(flight);
      return;
    }

    let frame = 0;
    let animation: Animation | undefined;
    const finish = () => onFinish(flight);
    const onMotionChange = () => { if (media.matches) finish(); };
    // Covers an unavailable target or a browser that does not deliver animation events.
    const timeout = window.setTimeout(finish, FLIGHT_DURATION + 180);

    function start() {
      const destination = target.current?.getBoundingClientRect();
      if (!destination?.width || !destination.height) {
        frame = requestAnimationFrame(start);
        return;
      }
      const x = destination.x - source.x;
      const y = destination.y - source.y;
      const scaleX = destination.width / source.width;
      const scaleY = destination.height / source.height;
      const tiltScaleX = 1 + (scaleX - 1) * TILT_OFFSET;
      const tiltScaleY = 1 + (scaleY - 1) * TILT_OFFSET;
      animation = proxy!.animate([
        { transform: 'perspective(1400px) translate(0, 0) scale(1, 1) rotateX(0deg)' },
        {
          offset: TILT_OFFSET,
          transform: `perspective(1400px) translate(${x * TILT_OFFSET}px, ${y * TILT_OFFSET}px) scale(${tiltScaleX}, ${tiltScaleY}) rotateX(-3.5deg)`,
        },
        { transform: `perspective(1400px) translate(${x}px, ${y}px) scale(${scaleX}, ${scaleY}) rotateX(0deg)` },
      ], { duration: FLIGHT_DURATION, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'forwards' });
      animation.addEventListener('finish', finish, { once: true });
    }

    media.addEventListener('change', onMotionChange);
    // Let the route apply its scroll lock before reading the fixed stage bounds.
    frame = requestAnimationFrame(start);
    return () => {
      window.clearTimeout(timeout);
      cancelAnimationFrame(frame);
      media.removeEventListener('change', onMotionChange);
      animation?.removeEventListener('finish', finish);
      animation?.cancel();
    };
  }, [flight, source, target, onFinish]);

  return (
    <div ref={proxyRef} className={`agent-flight-layer wallet-accent--${agentAccent(agentId)}`}
      aria-hidden="true" style={geometry}>
      <AgentIcon id={agentId} name={agentName} relief />
    </div>
  );
}
