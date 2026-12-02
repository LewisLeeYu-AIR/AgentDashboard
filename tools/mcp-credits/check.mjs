#!/usr/bin/env node
// 凭据自测：直接调用 WorkBuddy 官方接口，只输出结果摘要，绝不打印凭据。
//   node tools/mcp-credits/check.mjs
// 读环境变量：WORKBUDDY_COOKIE（或 WORKBUDDY_TOKEN）；可选 WORKBUDDY_BASE 覆盖域名。
import { fetchWorkbuddy } from './server.mjs';

const show = (name, ok, detail) => {
  console.log(`${ok ? '✓' : '✗'} ${name}  ${detail}`);
};

const mask = (v) => (v ? `已设置（${v.length} 字符）` : '未设置');
console.log(`WORKBUDDY_COOKIE ${mask(process.env.WORKBUDDY_COOKIE)}`);
console.log(`WORKBUDDY_TOKEN ${mask(process.env.WORKBUDDY_TOKEN)}`);
console.log('');

let failed = 0;
try {
  const w = await fetchWorkbuddy();
  show('WorkBuddy', true, `已用 ${w.used} / ${w.total ?? '未知'}，剩余 ${w.remaining ?? '未知'}，套餐 ${w.plan ?? '未知'}`);
} catch (error) {
  failed += 1;
  show('WorkBuddy', false, error.message);
}
// 不用 process.exit：让 fetch 连接与超时定时器自然收尾，避免 Windows 上 libuv 退出断言
process.exitCode = failed === 0 ? 0 : 1;
