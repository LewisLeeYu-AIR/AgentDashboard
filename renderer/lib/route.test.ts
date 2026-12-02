import { describe, expect, it } from 'vitest';
import { isSettingsPath, parseRoute, routeToPath, type Route } from './route';

describe('dashboard routes', () => {
  it.each<[string, Route]>([
    ['/', { view: 'wallet' }],
    ['/overview', { view: 'overview' }],
    ['/agent/a%3Ab', { view: 'agent', agentId: 'a:b' }],
    ['/settings', { view: 'settings' }],
  ])('round trips %s', (path, route) => {
    expect(parseRoute(path)).toEqual(route);
    expect(routeToPath(route)).toBe(path);
  });

  it.each(['/agent/%ZZ', '/agent/', '/agent/foo/bar', '/unknown', '/settings-other'])(
    'falls back to the wallet for %s', (path) => expect(parseRoute(path)).toEqual({ view: 'wallet' }),
  );

  it('identifies the settings path', () => {
    expect(isSettingsPath('/settings')).toBe(true);
    expect(isSettingsPath('/settings-other')).toBe(false);
  });
});
