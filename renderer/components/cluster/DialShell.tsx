import { useId } from 'react';
import type { Freshness, Health, Metric } from '../../../core/types';
import { SWEEP_TIMING, type BootPhase } from '../../hooks/useStartupSelfTest';
import { dialReadout } from '../../lib/format';
import {
  angleForRatio,
  ARC_SEGMENTS,
  DANGER_ZONE,
  describeArc,
  MAJOR_TICKS,
  MINOR_TICKS,
  polarPoint,
  RADIUS,
} from '../../lib/gauge-math';
import { metricRatio, needleRatio, quotaTone, shouldShowValues, timeRatio } from '../../lib/state';

const DIAL_SETTLE_MS = 800;

interface DialShellProps {
  metric: Metric;
  mode: 'arc' | 'balance';
  health: Health;
  freshness: Freshness;
  now: number;
  bootPhase: BootPhase;
}

/**
 * 主表盘（3D 镀铬版）：
 * - 270° 整圆扫角，0 在左下、50 在顶、100 在右下，底部 90° 空缺
 * - 镜面不锈钢外圈由 .dial-shell 的 CSS conic-gradient / 镜面扫光伪元素绘制，
 *   只包住圆形仪表外圈，不触及卡片或页面
 * - 盘面深蓝黑（暗）/ 陶瓷白（亮）径向渐变 + 内凹阴影
 * - 蓝色分段发光进度弧（R110，5% 分段缝）
 * - 红色楔形实体指针（横向渐变高光 + 侧影 + 投影）与银色轴承
 *
 * 几何与数据逻辑全部沿用 gauge-math.ts / lib/state.ts，不在此重定义。
 */
export function DialShell({ metric, mode, health, freshness, now, bootPhase }: DialShellProps) {
  const id = useId().replace(/:/g, '');
  const noData = health === 'no-data';
  const showValues = shouldShowValues(health, freshness);
  const ratio = metricRatio(metric);
  const time = mode === 'arc' ? timeRatio(metric, now) : null;
  const tone = quotaTone(metric, time);
  const actualNeedle = needleRatio(metric, health, freshness);
  const bootNeedle = bootPhase === 'lamps' ? 0 : bootPhase === 'sweep' || bootPhase === 'hold' ? 1 : null;
  // 余额型读数没有满量程（threshold 为 null）时 needleRatio 返回 null，指针会整根消失；
  // 这类表盘保留一根归到 0 位的待机指针，不画额度弧、不编造任何额度比例。
  const standbyNeedle = actualNeedle === null && showValues ? 0 : actualNeedle;
  const displayNeedle = standbyNeedle === null ? null : bootNeedle ?? standbyNeedle;
  const arcRatio = freshness === 'expired' && health !== 'unreachable' ? 0 : ratio;
  const reading = dialReadout(metric);
  const currencyPrefix = reading.unit === '¥' || reading.unit === '$';
  const isDanger = tone === 'danger' && health === 'ok' && freshness !== 'expired';
  const centerMessage = health === 'auth-required' ? '需重新登录' : noData ? '无数据' : null;
  const transitionDuration = bootPhase === 'sweep' ? SWEEP_TIMING.sweep
    : bootPhase === 'settle' ? SWEEP_TIMING.settle
    : bootPhase === 'lamps' || bootPhase === 'hold' ? 0 : DIAL_SETTLE_MS;
  const transitionTiming = bootPhase === 'sweep' || bootPhase === 'done' ? 'var(--ease-sweep)' : 'var(--ease-mech)';

  const value = centerMessage ?? (showValues ? reading.value : '—');
  const label = centerMessage ? '' : reading.label;
  const stateLabel = !showValues || health !== 'ok' ? ''
    : tone === 'danger' ? '额度紧张' : tone === 'warning' ? '超额消耗' : '';
  // 余额型只用顶部「½」作刻度数字：底部 0 / REF 会与中心读数挤在一起
  const labeledTicks = mode === 'balance'
    ? MAJOR_TICKS.filter((tick) => tick === 0.5)
    : metric.unit === 'point' || metric.kind === 'counter'
      ? MAJOR_TICKS.filter((tick) => tick > 0.1 && tick < 0.9) : MAJOR_TICKS;

  const needleAngle = displayNeedle === null ? null : angleForRatio(displayNeedle);

  /**
   * 红色实体指针外形：本地坐标系里指向 +x（0°），由外层 rotate 转到目标角度。
   * 根部较宽、尖端收窄的楔形；横向渐变给出圆柱高光与暗红侧影。
   */
  const halfBase = 3.6;
  const halfTip = 0.7;
  const tipX = 130 + RADIUS.needle;
  const needleShape = needleAngle === null ? null : [
    `130,${(130 - halfBase).toFixed(2)}`,
    `${tipX.toFixed(2)},${(130 - halfTip).toFixed(2)}`,
    `${tipX.toFixed(2)},${(130 + halfTip).toFixed(2)}`,
    `130,${(130 + halfBase).toFixed(2)}`,
  ].join(' ');

  const arcTone = tone === 'danger' ? 'danger' : tone === 'warning' ? 'warning' : 'normal';
  const valueTone = tone === 'danger' ? 'danger' : tone === 'warning' ? 'warning' : 'normal';
  // 只有拿到可信额度数据时才染警戒区；需登录 / 无数据等占位状态不参与
  const alertZone = health === 'ok' && freshness !== 'expired' && tone !== null && tone !== 'normal';
  // 蓝色额度弧跟随指针：扫针各阶段用指针位置（0 → 满量程 → 真实读数），
  // 稳态回落到额度数据；路径常驻，保证 dashoffset 过渡有起点。
  const visibleArcRatio = displayNeedle ?? arcRatio;
  const hasQuotaArc = arcRatio !== null;
  // 过渡时长 / 缓动与指针完全一致，蓝弧才能与指针同步移动
  const arcTransition = `stroke-dashoffset ${transitionDuration}ms ${transitionTiming}, stroke 200ms`;
  // 指针扫动期间只画平滑蓝弧，分段缝留到落位后显示，避免缝位与弧长错开
  const needleSweeping = bootPhase !== 'done' && displayNeedle !== null;

  return (
    <div className={`dial-shell dial-shell--${freshness} dial-shell--${health}`}>
      <svg
        className={`dial dial--${freshness} dial--${health} dial--${mode}`}
        viewBox="0 0 260 260"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id={`face-${id}`} cx="42%" cy="32%" r="78%">
            <stop offset="0%" stopColor="var(--dial-face-1)" />
            <stop offset="62%" stopColor="var(--dial-face-2)" />
            <stop offset="100%" stopColor="var(--dial-face-3)" />
          </radialGradient>
          {/* 盘面边缘内凹阴影（userSpaceOnUse 精确对齐 R117） */}
          <radialGradient id={`inner-concave-${id}`} gradientUnits="userSpaceOnUse" cx="130" cy="130" r={RADIUS.face}>
            <stop offset="0%" stopColor="var(--dial-face-edge)" stopOpacity="0" />
            <stop offset="70%" stopColor="var(--dial-face-edge)" stopOpacity="0" />
            <stop offset="100%" stopColor="var(--dial-face-edge)" stopOpacity="0.85" />
          </radialGradient>
          <linearGradient id={`chrome-${id}`} x1="8%" y1="2%" x2="92%" y2="98%">
            <stop offset="0%" stopColor="var(--chrome-hi)" />
            <stop offset="24%" stopColor="var(--chrome-mid)" />
            <stop offset="52%" stopColor="var(--chrome-lo)" />
            <stop offset="74%" stopColor="var(--chrome-mid)" />
            <stop offset="100%" stopColor="var(--chrome-hi)" />
          </linearGradient>
          <radialGradient id={`hub-${id}`} cx="36%" cy="30%" r="72%">
            <stop offset="0%" stopColor="var(--hub-1)" />
            <stop offset="32%" stopColor="var(--hub-2)" />
            <stop offset="70%" stopColor="var(--hub-3)" />
            <stop offset="100%" stopColor="var(--hub-4)" />
          </radialGradient>
          {/* 红色指针横向渐变：暗红侧影 → 亮红顶高光 → 暗红侧影 */}
          <linearGradient id={`needle-red-${id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--needle-red-lo)" />
            <stop offset="24%" stopColor="var(--needle-red)" />
            <stop offset="44%" stopColor="var(--needle-red-hi)" />
            <stop offset="60%" stopColor="var(--needle-red)" />
            <stop offset="100%" stopColor="var(--needle-red-lo)" />
          </linearGradient>
          <filter id={`needle-shadow-${id}`} x="-30%" y="-120%" width="180%" height="340%">
            <feGaussianBlur stdDeviation="1.5" />
          </filter>
          <filter id={`glow-${id}`} x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="2.2" result="blur" />
            <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>

        {/* 盘面：径向渐变 + 内凹边缘阴影 */}
        <circle cx="130" cy="130" r={RADIUS.face} fill={`url(#face-${id})`} />
        <circle cx="130" cy="130" r={RADIUS.face} fill={`url(#inner-concave-${id})`} pointerEvents="none" />

        {!noData && (
          <>
            {/* 进度带底槽 */}
            <path
              className="dial__track"
              d={describeArc(RADIUS.quota, 0, 1)}
              strokeWidth={RADIUS.quotaBand}
            />

            {/* 蓝色额度弧：整条 270° 路径 + dashoffset 揭示，长度随指针扫针同步移动 */}
            {hasQuotaArc && (
              <path
                className={`dial__quota dial__quota--${arcTone} ${isDanger ? 'is-pulsing' : ''}`}
                d={describeArc(RADIUS.quota, 0, 1)}
                strokeWidth={RADIUS.quotaBand}
                pathLength={100}
                strokeDasharray="100"
                strokeDashoffset={100 * (1 - (visibleArcRatio ?? 0))}
                style={{ transition: arcTransition }}
                filter={`url(#glow-${id})`}
              />
            )}

            {/* 分段缝：指针落位后按稳态弧长显示 */}
            {hasQuotaArc && (arcRatio ?? 0) > 0 && !needleSweeping && (
              <g className="dial__segments">
                {ARC_SEGMENTS.filter((segment) => segment < (arcRatio ?? 0) - 0.005).map((segment) => {
                  const angle = angleForRatio(segment);
                  const outer = polarPoint(RADIUS.quota + RADIUS.quotaBand / 2, angle);
                  const inner = polarPoint(RADIUS.quota - RADIUS.quotaBand / 2, angle);
                  return (
                    <line
                      key={segment}
                      x1={outer.x.toFixed(2)}
                      y1={outer.y.toFixed(2)}
                      x2={inner.x.toFixed(2)}
                      y2={inner.y.toFixed(2)}
                    />
                  );
                })}
              </g>
            )}

            {/* 刻度环：警戒区内的刻度染上警示色 */}
            <g className="dial__ticks">
              {MINOR_TICKS.map((tick) => {
                const angle = angleForRatio(tick);
                const outer = polarPoint(RADIUS.tickOuter, angle);
                const inner = polarPoint(RADIUS.tickMinorInner, angle);
                const danger = tick <= DANGER_ZONE && alertZone;
                return (
                  <line
                    key={tick}
                    className={`dial__tick dial__tick--minor ${danger ? 'dial__tick--alert' : ''}`}
                    x1={outer.x.toFixed(2)}
                    y1={outer.y.toFixed(2)}
                    x2={inner.x.toFixed(2)}
                    y2={inner.y.toFixed(2)}
                  />
                );
              })}
              {MAJOR_TICKS.map((tick) => {
                const angle = angleForRatio(tick);
                const outer = polarPoint(RADIUS.tickOuter, angle);
                const inner = polarPoint(RADIUS.tickMajorInner, angle);
                const danger = tick <= DANGER_ZONE && alertZone;
                return (
                  <line
                    key={tick}
                    className={`dial__tick dial__tick--major ${danger ? 'dial__tick--alert' : ''}`}
                    x1={outer.x.toFixed(2)}
                    y1={outer.y.toFixed(2)}
                    x2={inner.x.toFixed(2)}
                    y2={inner.y.toFixed(2)}
                  />
                );
              })}
            </g>

            {/* 刻度数字 */}
            {!centerMessage && (
              <g className="dial__numerals">
                {labeledTicks.map((tick) => {
                  const point = polarPoint(RADIUS.numeral, angleForRatio(tick));
                  const text = mode === 'balance' ? '½' : String(Math.round(tick * 100));
                  return (
                    <text key={tick} data-compact={tick === 0 || tick === .5 || tick === 1 || undefined}
                      x={point.x.toFixed(2)} y={point.y.toFixed(2)} dominantBaseline="central"
                      textAnchor={tick === 0 ? 'end' : tick === 1 ? 'start' : 'middle'}>
                      {text}
                    </text>
                  );
                })}
              </g>
            )}

            {/* 红色实体指针：投影 → 渐变主体 → 顶高光 / 底侧影 */}
            {needleShape && (
              <g
                className={`dial__needle ${health === 'unreachable' ? 'is-dimmed' : ''} ${isDanger ? 'is-danger' : ''}`}
                style={{
                  transform: `rotate(${needleAngle}deg)`,
                  transitionDuration: `${transitionDuration}ms`,
                  transitionTimingFunction: transitionTiming,
                }}
                filter={isDanger || bootPhase === 'sweep' || bootPhase === 'settle' ? `url(#glow-${id})` : undefined}
              >
                <polygon
                  className="dial__needle-shadow"
                  points={needleShape}
                  transform="translate(1.6 2.6)"
                  filter={`url(#needle-shadow-${id})`}
                />
                <polygon className="dial__needle-body" points={needleShape} fill={`url(#needle-red-${id})`} />
                <line
                  className="dial__needle-top"
                  x1="130" y1={(130 - halfBase * 0.72).toFixed(2)}
                  x2={tipX.toFixed(2)} y2={(130 - halfTip * 0.6).toFixed(2)}
                />
                <line
                  className="dial__needle-bottom"
                  x1="130" y1={(130 + halfBase * 0.72).toFixed(2)}
                  x2={tipX.toFixed(2)} y2={(130 + halfTip * 0.6).toFixed(2)}
                />
              </g>
            )}

            {/* 轴毂：银色轴承环 + 球面高光 */}
            <circle className="dial__hub-shadow" cx="130" cy="131.5" r={RADIUS.hub + 1.5} />
            <circle className="dial__hub-bearing" cx="130" cy="130" r={RADIUS.hub + 2.4} stroke={`url(#chrome-${id})`} />
            <circle cx="130" cy="130" r={RADIUS.hub} fill={`url(#hub-${id})`} />
            <circle className="dial__hub-glint" cx="127.4" cy="127.4" r="2.1" />
          </>
        )}

        {(health === 'auth-required' || health === 'unreachable') && (
          <circle className="dial__fog" cx="130" cy="130" r={RADIUS.face - 2} />
        )}

        {/* 中心大读数：落在轴毂下方的空缺区 */}
        <text
          key={value}
          className={`dial__value dial__value--${valueTone} ${centerMessage ? 'dial__value--message' : ''} ${!centerMessage && metric.unit === 'point' ? 'dial__value--credits' : ''}`}
          x="130"
          y="178"
          textAnchor="middle"
        >
          {currencyPrefix && showValues && !centerMessage && <tspan className="dial__unit dial__unit--prefix">{reading.unit}</tspan>}
          {value}
          {!currencyPrefix && showValues && !centerMessage && <tspan className="dial__unit" dx="3">{reading.unit}</tspan>}
        </text>
        {label && <text className="dial__label" x="130" y="199" textAnchor="middle">{label}</text>}
        {stateLabel && <text className={`dial__state dial__state--${tone}`} x="130" y="216" textAnchor="middle">{stateLabel}</text>}

        {/* 玻璃罩反光 */}
        <path className="dial__glass" d="M 42 96 A 96 96 0 0 1 208 56" />
        <path className="dial__glass-edge" d="M 58 68 A 102 102 0 0 1 156 30" />
      </svg>
    </div>
  );
}
