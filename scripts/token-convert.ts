import { readFile } from 'node:fs/promises';
import { calculateQuota, estimateTokensFromQuota, tokensFromTokenQuota } from '../core/token-meter/rules.js';

async function main() {
  const path = process.argv[2];
  if (!path || path === '--help') {
    console.log('npm run tokens:convert -- <calculation.json>\n格式和规则示例见 docs/05-Token计量与额度估算方案.md。');
    return;
  }
  const input = JSON.parse(await readFile(path, 'utf8'));
  const result = input.mode === 'token-limit' ? tokensFromTokenQuota(input.quota)
    : input.mode === 'quota-from-tokens' ? calculateQuota(input.tokens, input.rule, input.context)
      : input.mode === 'tokens-from-quota' ? estimateTokensFromQuota(input.consumed, input.rule, input.context, input.assumptions)
        : null;
  if (!result) throw new Error('unsupported-conversion-mode');
  console.log(JSON.stringify(result, null, 2));
}
void main().catch(() => {
  console.error('无法换算：检查输入结构、完整 Token 分项、规则适用范围与已确认的假设。');
  process.exitCode = 1;
});
