import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AgentSnapshot } from '../core/types';
import { DashboardShell } from './components/shell/DashboardShell';
import { openAgentWindow, revealAgentTab } from './lib/agent-window';
import { ConnectionState } from './components/shell/ConnectionState';
import type { WalletMotion } from './components/wallet/WalletDeck';
import { useDashboard } from './hooks/useDashboard';
import { useNeedleSweep } from './hooks/useNeedleSweep';
import { AgentPage } from './pages/AgentPage';
import { SettingsPage } from './pages/SettingsPage';
import { WalletPage } from './pages/WalletPage';
import { toolName } from './lib/agent-presentation';
import { detailLabel } from './lib/agent-detail';
import { parseRoute, routeToPath, type Route } from './lib/route';

type DashboardRoute = Exclude<Route, { view: 'settings' }>;
type WalletFocus = { agentId: string } | 'more' | 'overview';
type LeavingView = 'wallet' | 'agent';
interface RouteOptions {
  source?: WalletFocus | null;
}
const APP_TITLE = 'Agent 额度仪表台';
const VIEW_EXIT_MS = 200;

export default function App() {
  const dashboard = useDashboard();
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname));
  const baseRouteRef = useRef<DashboardRoute>(route.view === 'settings' ? { view: 'overview' } : route);
  const [walletMotion, setWalletMotion] = useState<WalletMotion>(() =>
    route.view === 'wallet' && !document.documentElement.classList.contains('folder-window') ? 'intro' : 'idle');
  const [motionAllowed, setMotionAllowed] = useState(false);
  const [leavingView, setLeavingView] = useState<LeavingView | null>(null);
  const pendingExit = useRef<{ timer: number; complete: () => void } | null>(null);
  const [windowQuery] = useState(() => new URLSearchParams(window.location.search).has('standalone') ? window.location.search : '');
  const separateWindow = Boolean(windowQuery);
  const walletLayer = useRef<HTMLDivElement>(null);
  const routeSource = useRef<WalletFocus | null>(null);
  const walletFocus = useRef<WalletFocus | null>(null);
  const restoreWalletFocus = useRef(false);
  const settingsTrigger = useRef<HTMLElement | null>(null);
  const [enteredAgent, setEnteredAgent] = useState<AgentSnapshot>();

  const hasSnapshot = Boolean(dashboard.snapshot) && dashboard.connection === 'online';
  const finishWalletMotion = useCallback(() => setWalletMotion('idle'), []);
  const settingsOpen = route.view === 'settings';
  const baseRoute = settingsOpen ? baseRouteRef.current : route;
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('overview-window', root.classList.contains('folder-window') && baseRoute.view === 'overview');
    return () => root.classList.remove('overview-window');
  }, [baseRoute.view]);
  const agentId = baseRoute.view === 'agent' ? baseRoute.agentId : undefined;
  const currentAgent = dashboard.snapshot?.agents.find((agent) => agent.id === agentId);
  const agent = currentAgent ?? (enteredAgent?.id === agentId ? enteredAgent : undefined);
  const dashboardLive = hasSnapshot && (route.view === 'overview' || (route.view === 'agent' && Boolean(agent)));
  // 详情页进入的扫针触发：用 live 门控，等飞行动画结束、页面真正可见后才计数，
  // 否则 token 在 enabled=false 时被吸收，进入详情看不到扫针。
  const detailSweepId = dashboardLive && agentId ? agentId : null;
  const { phase, selfTesting } = useNeedleSweep(
    dashboard.runtime?.instanceId ?? null, dashboard.sweepToken, dashboardLive, detailSweepId,
  );

  const beginExit = useCallback((view: LeavingView, complete: () => void) => {
    if (pendingExit.current) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      complete();
      return;
    }
    pendingExit.current = { timer: window.setTimeout(complete, VIEW_EXIT_MS), complete };
    setLeavingView(view);
  }, []);

  useEffect(() => () => {
    if (pendingExit.current) window.clearTimeout(pendingExit.current.timer);
  }, []);

  useEffect(() => {
    if (!agentId) setEnteredAgent(undefined);
    else if (currentAgent) setEnteredAgent((entered) => entered?.id === agentId ? entered : currentAgent);
  }, [agentId, currentAgent]);

  useEffect(() => {
    if (dashboard.connection !== 'offline') return;
    pendingExit.current?.complete();
    if (dashboard.snapshot) finishWalletMotion();
  }, [dashboard.connection, dashboard.snapshot, finishWalletMotion]);

  const applyRoute = useCallback((next: Route, { source = null }: RouteOptions = {}) => {
    if (pendingExit.current) {
      window.clearTimeout(pendingExit.current.timer);
      pendingExit.current = null;
      setLeavingView(null);
    }
    const previous = baseRouteRef.current;
    if (next.view !== 'settings') {
      if (next.view === 'wallet' && previous.view !== 'wallet') {
        walletFocus.current = routeSource.current;
        restoreWalletFocus.current = true;
        if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) setWalletMotion('quick');
      }
      baseRouteRef.current = next;
      routeSource.current = source;
    }
    if (next.view === 'agent' || next.view === 'overview') setWalletMotion('idle');
    setRoute(next);
  }, []);

  const navigate = useCallback((next: Route, options: RouteOptions = {}) => {
    const path = routeToPath(next);
    if (window.location.pathname !== path) {
      const destination = next.view === 'agent' ? path + windowQuery : path;
      window.history.pushState({ walletFocus: options.source ?? null }, '', destination);
    }
    applyRoute(next, options);
  }, [applyRoute, windowQuery]);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const next = parseRoute(window.location.pathname);
      const complete = () => applyRoute(next, { source: event.state?.walletFocus as WalletFocus | undefined });
      if (hasSnapshot && next.view === 'wallet' && route.view === 'agent' && !pendingExit.current) {
        beginExit('agent', complete);
      } else {
        complete();
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [applyRoute, beginExit, hasSnapshot, route.view]);

  const agentTitle = agent && (detailLabel(toolName(agent)) ?? 'Agent');
  useEffect(() => {
    document.title = settingsOpen ? `设置 · ${APP_TITLE}` : agentTitle ? `${agentTitle} · ${APP_TITLE}` : APP_TITLE;
    document.documentElement.classList.toggle('is-settings-open', settingsOpen);
    document.documentElement.classList.toggle('is-agent-open', agentId !== undefined);
    return () => document.documentElement.classList.remove('is-settings-open', 'is-agent-open');
  }, [agentId, agentTitle, settingsOpen]);

  const backToWallet = useCallback(() => {
    if (route.view === 'agent' && separateWindow) {
      if (window.returnToAgentSource) { window.returnToAgentSource(); return; }
      const stage = document.querySelector<HTMLElement>('.agent-stage');
      const close = () => { window.opener?.focus(); window.close(); };
      if (stage && !stage.hasAttribute('data-returning')) {
        stage.setAttribute('data-returning', '');
        revealAgentTab(stage, close);
      } else if (!stage) close();
      return;
    }
    const complete = () => navigate({ view: 'wallet' });
    if (route.view === 'agent') beginExit('agent', complete);
    else complete();
  }, [beginExit, navigate, route.view, separateWindow]);
  useEffect(() => {
    if (route.view !== 'agent') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) backToWallet();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [route.view, backToWallet]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      setMotionAllowed(!media.matches);
      if (media.matches) {
        finishWalletMotion();
        pendingExit.current?.complete();
      }
    };
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, [finishWalletMotion]);

  useEffect(() => {
    if (route.view !== 'wallet' || !hasSnapshot || walletMotion !== 'idle' || !restoreWalletFocus.current) return;
    const timer = requestAnimationFrame(() => {
      const layer = walletLayer.current;
      const source = walletFocus.current;
      const target = source === 'more' || source === 'overview'
        ? layer?.querySelector<HTMLElement>(`[data-wallet-focus="${source}"]`)
        : Array.from(layer?.querySelectorAll<HTMLElement>('.wallet-deck [data-agent-id]') ?? [])
          .find((element) => element.dataset.agentId === source?.agentId);
      (target ?? layer?.querySelector<HTMLElement>('h1'))?.focus();
      restoreWalletFocus.current = false;
    });
    return () => cancelAnimationFrame(timer);
  }, [route.view, hasSnapshot, walletMotion]);

  const openSettings = useCallback(() => {
    settingsTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    navigate({ view: 'settings' });
  }, [navigate]);

  const closeSettings = useCallback(() => {
    navigate(baseRouteRef.current, { source: routeSource.current });
    requestAnimationFrame(() => settingsTrigger.current?.focus({ preventScroll: true }));
  }, [navigate]);

  if (!hasSnapshot || !dashboard.snapshot) {
    return (
      <ConnectionState loading={dashboard.loading} error={dashboard.error} agentId={agentId}
        onRetry={() => void dashboard.initialize()} />
    );
  }

  const walletInactive = baseRoute.view !== 'wallet';
  const walletHidden = walletInactive;
  const actions = {
    connection: dashboard.connection,
    refreshing: dashboard.refreshing,
    onRefresh: () => void dashboard.loadSnapshot(true),
    onOpenSettings: openSettings,
  };
  const dashboardProps = {
    now: dashboard.now,
    tokens: dashboard.tokens,
    tokenError: dashboard.tokenError,
    periodTokens: dashboard.periodTokens,
    historyError: dashboard.historyError,
    announcement: dashboard.announcement,
    bootPhase: phase,
    selfTesting,
    tokenCounterPeriod: dashboard.settings?.tokenCounterPeriod ?? 'auto',
  } as const;

  return (
    <div className="app-shell">
      <div className="ambient-sheen" aria-hidden="true" />
      <div className={`dashboard-layer ${settingsOpen ? 'is-dimmed' : ''}${baseRoute.view === 'agent' ? ' has-agent-stage' : ''}${leavingView === 'agent' ? ' is-agent-leaving' : ''}`}
        inert={settingsOpen || leavingView === 'agent'}>
        <div ref={walletLayer} className={`wallet-layer${walletHidden ? ' is-hidden' : ''}${leavingView === 'wallet' ? ' is-overview-leaving' : ''}`}
          inert={walletInactive || leavingView === 'wallet'} aria-hidden={walletInactive}>
          <WalletPage {...actions} snapshot={dashboard.snapshot} now={dashboard.now}
            error={dashboard.error} announcement={dashboard.announcement} active={!walletInactive && !settingsOpen} motion={motionAllowed ? walletMotion : 'idle'} paused={settingsOpen} onMotionEnd={finishWalletMotion}
            onOpenAgent={openAgentWindow}
            onOpenOverview={() => {
              finishWalletMotion();
              beginExit('wallet', () => navigate({ view: 'overview' }, { source: 'overview' }));
            }} />
        </div>

        {baseRoute.view === 'overview' && (
          <DashboardShell {...dashboardProps} {...actions} snapshot={dashboard.snapshot}
            history={dashboard.history} error={dashboard.error} onBack={backToWallet} />
        )}

        {baseRoute.view === 'agent' && (
          <AgentPage standalone={separateWindow} key={agentId} {...dashboardProps} {...actions} agent={agent} removed={Boolean(agent && !currentAgent)}
            activeGroup={dashboard.activeGroup} onSelectGroup={dashboard.selectGroup}
            historyPoints={dashboard.history?.agents.find((item) => item.agentId === agentId)?.points}
            errors={dashboard.snapshot.errors.filter((item) => item.agentId === agentId)}
            connectionError={dashboard.error} onBack={backToWallet} />
        )}
      </div>


      {settingsOpen && (
        <SettingsPage agents={dashboard.snapshot.agents} onClose={closeSettings}
          onSaved={() => void dashboard.loadSnapshot()} />
      )}
    </div>
  );
}
