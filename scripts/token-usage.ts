import { join } from 'node:path';
import { defaultPaths } from '../core/config.js';
import { createTokenMeter } from '../core/token-meter/index.js';
import { periodRange, type MeterPeriod } from '../core/token-meter/periods.js';

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log('npm run tokens -- --agent codex|zcode --period day|calendar-week|rolling-5h|last-7-days [--provider ID] [--format json] [--timezone Asia/Shanghai]');
    return;
  }
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    if (!['--agent', '--period', '--provider', '--format', '--timezone'].includes(args[i]) || !args[i + 1]
      || args[i + 1].startsWith('--') || options.has(args[i])) throw new Error('invalid-arguments; use --help');
    options.set(args[i], args[i + 1]);
  }
  const agent = options.get('--agent');
  if (agent && !['codex', 'zcode'].includes(agent)) throw new Error('unsupported-agent');
  const period = options.get('--period') ?? 'day';
  if (!['day', 'calendar-week', 'rolling-5h', 'last-7-days'].includes(period)) throw new Error('unsupported-period');
  if (options.has('--format') && options.get('--format') !== 'json') throw new Error('unsupported-format');
  const range = periodRange(period as MeterPeriod, Date.now(), options.get('--timezone') ?? 'Asia/Shanghai');
  const meter = createTokenMeter({ directory: join(defaultPaths().dir, 'token-meter') });
  const deadline = Date.now() + 30_000;
  let report;
  do {
    await meter.sync({ budgetMs: 1000 });
    report = await meter.query({ ...(agent ? { agentId: agent } : {}),
      ...(options.has('--provider') ? { providerId: options.get('--provider')! } : {}) }, range);
  } while (report.coverage === 'warming' && Date.now() < deadline
    // 写锁被其他进程（如正在运行的仪表台）占用时本轮无法推进：不再空转到超时
    && !report.issues.some((issue) => issue.code === 'checkpoint-writer-busy'));
  const writerBusy = report.issues.some((issue) => issue.code === 'checkpoint-writer-busy');
  if (options.get('--format') === 'json') console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`${report.coverageLabel}\n${range.from} — ${range.to} (${range.timeZone})`);
    for (const s of report.summaries) console.log(`${s.scope.agentId} / ${s.scope.providerId} / ${s.scope.modelId ?? '未知模型'}${s.scope.isolationKey ? ' / 隔离会话' : ''}: ${s.reported.totalTokens ?? '未知'} Token，输入 ${s.reported.inputTokens ?? '未知'}，输出 ${s.reported.outputTokens ?? '未知'}，缓存 ${s.reported.cachedInputTokens ?? '未知'}；${s.unknownUsageRecords} 条用量未知`);
    if (!report.summaries.length) console.log('此范围没有可统计的记录。');
    if (report.issues.length) console.log(`计量状态：${report.issues.map((i) => `${i.code}(${i.count})`).join(', ')}`);
    if (writerBusy) console.log('账本正被其他进程写入（例如正在运行的仪表台），本次未回填；关闭后稍后再试。');
    else if (report.coverage === 'warming') console.log('首次回填尚未完成，请再次运行以继续。');
  }
}
void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'token-query-failed');
  process.exitCode = 1;
});
