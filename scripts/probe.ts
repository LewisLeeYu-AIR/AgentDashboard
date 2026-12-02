// M0 数据探针（docs/01 §3.4 / docs/02 §4.1）——只做本地只读探测：
//   M0-1 凭据类型：只读取 key 名与结构，不输出任何值
//   M0-4 本地日志：~/.claude/projects/**/*.jsonl 的字段名、token 字段与去重键
// M0-2 CLI 能力与 M0-3 网络探测不在本脚本执行：
//   - 本机 CLI 均为 npm 启动器（.cmd/.ps1），无 shell 的安全执行不可行，需人工确认
//   - 网络探测涉及平台服务条款，需单独评估后人工执行
// 硬约束：不打印 token / cookie / 邮箱 / 响应正文；只读、不出本机。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

type CredentialType = 'oauth' | 'apikey' | 'none' | 'unknown';

/** 递归列出 JSON 的键名与值类型（≤2 层），绝不输出值本身 */
function keyShape(value: unknown, depth = 0, prefix = ''): string[] {
  if (depth > 2 || value === null || typeof value !== 'object') return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const t = Array.isArray(v) ? `array(${v.length})` : typeof v;
    out.push(`${prefix}${k}: ${t}`);
    if (typeof v === 'object' && v !== null) out.push(...keyShape(v, depth + 1, `${prefix}${k}.`));
  }
  return out;
}

function classifyCredential(keys: string[]): CredentialType {
  const flat = keys.join(' ').toLowerCase();
  if (/(refresh_token|access_token|id_token|expires_at|account_id)/.test(flat)) return 'oauth';
  if (/(api_key|apikey|sk-|secret)/.test(flat)) return 'apikey';
  return 'unknown';
}

function probeCredentialFile(path: string): { exists: boolean; credentialType: CredentialType; shape: string[] } {
  if (!existsSync(path)) return { exists: false, credentialType: 'none', shape: [] };
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const shape = keyShape(parsed);
    return { exists: true, credentialType: classifyCredential(shape), shape };
  } catch {
    return { exists: true, credentialType: 'unknown', shape: ['(not json)'] };
  }
}

function probeDirNames(path: string): string[] {
  if (!existsSync(path)) return [];
  try {
    return readdirSync(path).filter((n) => !n.startsWith('.')).slice(0, 30);
  } catch {
    return ['(unreadable)'];
  }
}

// ── M0-4 本地会话日志 ────────────────────────────────────────────────────

interface LogProbe {
  files: number;
  topKeys: string[];
  tokenFieldNames: string[];
  dedupKey: 'uuid' | 'id' | 'unconfirmed';
}

function probeClaudeLogs(): LogProbe {
  const empty: LogProbe = { files: 0, topKeys: [], tokenFieldNames: [], dedupKey: 'unconfirmed' };
  const projectsDir = join(homedir(), '.claude', 'projects');
  if (!existsSync(projectsDir)) return empty;
  const jsonlFiles: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 2 || jsonlFiles.length > 50) return;
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full, depth + 1);
      else if (entry.endsWith('.jsonl')) jsonlFiles.push(full);
    }
  };
  try {
    walk(projectsDir, 0);
  } catch {
    return empty;
  }
  const topKeys = new Set<string>();
  const tokenFields = new Set<string>();
  let dedupKey: LogProbe['dedupKey'] = 'unconfirmed';
  // 扫前 3 个文件的前 40 行：找 token 计数字段与去重键（只记字段名）
  for (const file of jsonlFiles.slice(0, 3)) {
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(0, 40);
    for (const l of lines) {
      try {
        const obj: Record<string, unknown> = JSON.parse(l) as Record<string, unknown>;
        for (const k of Object.keys(obj)) topKeys.add(k);
        if (typeof obj['uuid'] === 'string') dedupKey = 'uuid';
        else if (typeof obj['id'] === 'string') dedupKey = 'id';
        // message.usage.* 里的 token 计数字段名
        const msg = obj['message'];
        if (msg !== null && typeof msg === 'object') {
          const usage = (msg as Record<string, unknown>)['usage'];
          if (usage !== null && typeof usage === 'object') {
            for (const k of Object.keys(usage as Record<string, unknown>)) tokenFields.add(k);
          }
        }
      } catch {
        // 跳过坏行
      }
    }
  }
  return {
    files: jsonlFiles.length,
    topKeys: [...topKeys].slice(0, 30),
    tokenFieldNames: [...tokenFields].slice(0, 15),
    dedupKey,
  };
}

// ── 汇总输出 ─────────────────────────────────────────────────────────────

function line(title: string, body: string): void {
  console.log(`${title}: ${body}`);
}

function main(): void {
  console.log('# M0 探针输出（只含键名与结论，不含任何值）\n');

  console.log('## M0-1 凭据类型');
  const claudeCred = probeCredentialFile(join(homedir(), '.claude', '.credentials.json'));
  // 判定只依据字段名的自动分类，不预设凭据归属（不同机器上同一个文件的内容可能完全不同）
  line('- claude-code ~/.claude/.credentials.json', claudeCred.exists
    ? `存在｜自动判定 ${claudeCred.credentialType}（仅按字段名分类，不代表凭据归属）｜顶层键 ${claudeCred.shape.filter((k) => !k.includes('.')).join(', ') || '(空)'}`
    : '不存在');
  const codexCred = probeCredentialFile(join(homedir(), '.codex', 'auth.json'));
  line('- codex ~/.codex/auth.json', codexCred.exists
    ? `存在｜判定 ${codexCred.credentialType}｜字段 ${codexCred.shape.slice(0, 10).join(', ')}`
    : '不存在');
  const zcodeEntries = probeDirNames(join(homedir(), '.zcode'));
  line('- zcode ~/.zcode/', zcodeEntries.length ? `存在｜顶层条目 ${zcodeEntries.join(', ')}` : '不存在或为空');

  console.log('\n## M0-2 CLI 能力');
  line('- 说明', '本机 CLI 为 npm 启动器（.cmd/.ps1），脚本在无 shell 约束下不执行命令；可查询性待人工确认（claude/codex/zcode 的 --help 是否有 usage/quota 子命令）');

  console.log('\n## M0-4 本地会话日志（claude）');
  const logs = probeClaudeLogs();
  line('- jsonl 文件数', String(logs.files));
  line('- 顶层字段名', logs.topKeys.join(', ') || '无可解析样例');
  line('- token 计数字段', logs.tokenFieldNames.join(', ') || '样例中未出现 usage 字段（扫描范围有限）');
  line('- 去重键', logs.dedupKey === 'unconfirmed' ? '未确认' : `顶层 ${logs.dedupKey} 存在，可按其去重`);

  console.log('\n## 结论（只汇总本次探测到的事实；M0-2/M0-3 需人工执行，最终以 docs/providers/capability.md 为准）');
  line('- claude-code', `凭据文件${claudeCred.exists ? `存在，自动判定 ${claudeCred.credentialType}` : '不存在'}；${
    logs.files > 0 ? `发现 ${logs.files} 个 jsonl（扫描上限 51），本地日志可作为 token 消耗统计的数据来源` : '未发现 jsonl 日志，token 消耗统计暂无数据来源'}；额度接口可读性本脚本不探测`);
  line('- codex', `~/.codex/auth.json ${codexCred.exists ? `存在，自动判定 ${codexCred.credentialType}` : '不存在'}；额度接口可读性本脚本不探测`);
  line('- zcode', `~/.zcode ${zcodeEntries.length ? '存在' : '不存在或为空'}；凭据位置与额度接口本脚本不探测`);
}

main();
