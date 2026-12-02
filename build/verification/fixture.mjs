import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCore } from '../../dist/core/server.js';
import { makePaths } from '../../dist/core/config.js';
import { startOfDay, startOfWeek } from '../../dist/core/normalize.js';
import { createClaudeProvider } from '../../dist/core/providers/claude-code.js';
import { createMockProviders } from '../../dist/core/providers/mock.js';

const dir = dirname(fileURLToPath(import.meta.url));
const paths = makePaths(join(dir, 'fixture-data'));
const projectsDir = join(paths.dir, 'projects');
mkdirSync(projectsDir, { recursive: true });
const now = Date.now();
const primary = {
  kind: 'ratio', ratio: 0.8, remaining: null, limit: null, unit: 'pct',
  resetsAt: new Date(now + 3 * 3600_000).toISOString(),
  window: { kind: 'fiveHour', durationMs: 5 * 3600_000, startsAt: new Date(now - 2 * 3600_000).toISOString() },
};
writeFileSync(paths.manual, JSON.stringify({ 'claude-code': { primary, updatedAt: new Date(now).toISOString() } }));
writeFileSync(paths.history, JSON.stringify({ agents: [{ agentId: 'claude-code', points: [
  { fetchedAt: new Date(now - 3600_000).toISOString(), primary: { ...primary, ratio: 0.9 }, source: 'api', tokenPeriod: null },
  { fetchedAt: new Date(now - 1800_000).toISOString(), primary: { ...primary, ratio: 0.85 }, source: 'api', tokenPeriod: null },
] }], fetchedAt: new Date(now).toISOString(), error: null }));
const records = [
  { id: 'yesterday', at: startOfDay(now) - 60_000, tokens: 100 },
  { id: 'morning', at: startOfDay(now) + 60_000, tokens: 20 },
  { id: 'recent', at: now - 60_000, tokens: 3 },
];
writeFileSync(join(projectsDir, 'session.jsonl'), records.map((r) => JSON.stringify({
  uuid: r.id, timestamp: new Date(r.at).toISOString(), message: { usage: { input_tokens: r.tokens } },
})).join('\n'));
const providers = [
  createClaudeProvider({ projectsDir, settingsPath: join(paths.dir, 'no-settings.json'), manualPath: paths.manual }),
  ...createMockProviders({}).filter((provider) => provider.id !== 'claude-code'),
];
const handle = await startCore({ paths, providers, desiredPort: 0, staticDir: join(dir, '../../dist/web') });
console.log(JSON.stringify({
  base: `http://127.0.0.1:${handle.port}`,
  expected: Object.fromEntries(Object.entries({ day: startOfDay(now), week: startOfWeek(now), window: now - 2 * 3600_000 })
    .map(([period, start]) => [period, records.filter((record) => record.at >= start).reduce((sum, record) => sum + record.tokens, 0)])),
}));
process.on('SIGTERM', () => { void handle.close().then(() => process.exit(0)); });
