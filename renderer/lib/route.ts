export type Route =
  | { view: 'wallet' }
  | { view: 'overview' }
  | { view: 'agent'; agentId: string }
  | { view: 'settings' };

export function isSettingsPath(pathname: string): boolean {
  return pathname === '/settings';
}

export function parseRoute(pathname: string): Route {
  if (isSettingsPath(pathname)) return { view: 'settings' };
  if (pathname === '/overview') return { view: 'overview' };
  const match = /^\/agent\/([^/]+)$/.exec(pathname);
  if (match) {
    try {
      return { view: 'agent', agentId: decodeURIComponent(match[1]) };
    } catch {
      return { view: 'wallet' };
    }
  }
  return { view: 'wallet' };
}

export function routeToPath(route: Route): string {
  switch (route.view) {
    case 'agent': return `/agent/${encodeURIComponent(route.agentId)}`;
    case 'overview': return '/overview';
    case 'settings': return '/settings';
    case 'wallet': return '/';
  }
}
