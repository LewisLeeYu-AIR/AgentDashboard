import { readAntigravityQuota } from '../core/providers/antigravity.js';

const result = await readAntigravityQuota(new AbortController().signal);
if (result.health === 'ok') {
  console.log(JSON.stringify({ collectedAt: new Date().toISOString(), groups: result.groups }, null, 2));
} else {
  console.error(`${result.health} · ${result.reason}`);
  process.exitCode = 1;
}
