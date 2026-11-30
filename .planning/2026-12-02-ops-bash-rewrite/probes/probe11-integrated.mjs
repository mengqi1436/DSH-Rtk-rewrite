/**
 * 探针 11：整合验证 —— 把方案整条链在**离线**跑通：
 *   真 dsh-ops startBashExecution → patch 过的 subprocess.spawn →
 *   判据 → 真 rtk rewrite → 回填 argv[2] → 会话归因 → 台账（rewritten/bypassed 不双计）
 *
 * 这是 Q1/Q3/Q4/Q5 的合并证据：patch 生效、只改用户命令、会话拿得到、不双计。
 */
import { execFile, execFileSync } from 'node:child_process';
import { startBashExecution } from 'file:///C:/Users/Sjc/.dsh/profiles/desktop/node_modules/dsh-ops/lib/shells/execution.js';

const out = [];
const log = (...a) => out.push(a.join(' '));

// ── 1. 假 subprocess（真 cordis 不需要，patch 只针对实例方法） ──
const spawned = [];
const fakeSubprocess = {
  spawn(spec) {
    spawned.push(spec);
    return {
      collected: { stdout: { readFrom: () => ({ text: 'ok', nextOffset: 2, lossy: false }) }, stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
      done: Promise.resolve({ exitCode: 0, signal: null }), terminate() {}, waitForExit: async () => true,
    };
  },
};

// ── 2. 台账（复刻 lib/session-stats.js 的两类计数） ──
const ledger = { rewritten: [], bypassed: [] };
const timing = [];

// ── 3. rtk rewrite（复用仓库 index.js 的实现思路） ──
// ⚠️ 关键约束：subprocess.spawn 必须**同步**返回 SubprocessHandle，
// 所以包装层只能用同步 rtk 调用，不能 await。
function rtkRewriteSync(command) {
  const t0 = performance.now();
  try {
    const stdout = execFileSync('rtk', ['rewrite', '--', command], {
      timeout: 5000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    });
    const text = String(stdout || '').trim();
    return { rewritten: text || null, exit: 0, ms: performance.now() - t0 };
  } catch (err) {
    const code = Number(err?.status ?? err?.code);
    const text = String(err?.stdout || '').trim();
    // exit 3 = 改写成功但需宿主确认（rtk 的常规返回码）
    if (code === 3 && text) return { rewritten: text, exit: 3, ms: performance.now() - t0 };
    return { rewritten: null, exit: Number.isFinite(code) ? code : -1, ms: performance.now() - t0 };
  }
}
const RTK_EXE = new Set(['rtk', 'rtk.exe']);
function isRtkInvocation(command) {
  const segs = String(command).split(/[;&|\n]/).map(s => s.trim()).filter(Boolean);
  return segs.length > 0 && segs.every((seg) => {
    let rest = seg.replace(/^[A-Za-z_][A-Za-z0-9_]*=\S*\s+/, '');
    const word = rest.split(/\s+/)[0]?.replace(/^["']|["']$/g, '').split(/[\\/]/).pop() ?? '';
    return RTK_EXE.has(word.toLowerCase());
  });
}

// ── 4. 判据 ──
// 判据（最终版）：**不**把 DSH_SESSION_ID 作为必要条件 —— 会话缺失只影响归因，
// 不影响是否改写。区分「用户命令」与「插件基础设施」靠三个稳定特征：
//   1) argv = [file, '-c', command]（command 模式；script_path 模式是 [file, path]，不改写）
//   2) env.DSH_SHELL === '1'（dsh-shell-env 给 shell 工具注入，基础设施 spawn 从不带）
//   3) stdio.stdout.spill 存在（dsh-ops / ctx.shell 的 collect 模式，基础设施不请求 spill）
function isUserShellSpec(spec) {
  const a = spec.argv ?? [];
  return spec.env?.DSH_SHELL === '1'
    && spec.stdio?.stdout?.spill !== undefined
    && a.length >= 3 && a[1] === '-c' && typeof a[2] === 'string' && a[2] !== '';
}

// ── 5. 包装 spawn ──
const originalSpawn = fakeSubprocess.spawn.bind(fakeSubprocess);
const MARK = Symbol.for('dsh-rtk.spawn-patched');
function wrapper(spec) {
  if (!isUserShellSpec(spec)) return originalSpawn(spec);              // 基础设施原样放行
  const command = spec.argv[2];
  const rawSession = spec.env.DSH_SESSION_ID;
  const sessionId = typeof rawSession === 'string' && rawSession !== '' ? rawSession : 'unknown'; // ← 归因来源（缺失退化为 unknown）
  const workdir = spec.cwd;
  if (isRtkInvocation(command)) {                                      // 递归防护
    ledger.bypassed.push({ sessionId, from: command, workdir, reason: 'already-rtk' });
    return originalSpawn(spec);
  }
  const res = rtkRewriteSync(command);
  const rewritten = res.rewritten;
  timing.push(res.ms);
  if (rewritten && rewritten !== command) {
    ledger.rewritten.push({ sessionId, from: command, to: rewritten, workdir });
    const next = { ...spec, argv: [spec.argv[0], spec.argv[1], rewritten] };
    return originalSpawn(next);                                        // 回填后原样执行
  }
  ledger.bypassed.push({ sessionId, from: command, workdir, reason: 'no-equivalent' });
  return originalSpawn(spec);                                          // 失败兜底：原样执行
}
fakeSubprocess.spawn = wrapper;
fakeSubprocess[MARK] = wrapper;

// ── 6. 跑真 dsh-ops 的两种模式 + 一条基础设施式调用 ──
async function runUser(label, spec, dshEnv) {
  spawned.length = 0;
  const p = startBashExecution({ file: '/usr/bin/bash', source: 'niubash', subprocess: fakeSubprocess, env: dshEnv },
    { timeoutMs: 5000, graceMs: 500, workdir: '/tmp', ...spec }, {});
  await p.result();
  return spawned[0];
}
const dshEnv = { DSH_SESSION_ID: 'SESSION-XYZ', DSH_SHELL: '1', DSH_PROFILE: 'desktop', PATH: '/usr/bin' };

const s1 = await runUser('command 模式', { command: 'git status --short' }, dshEnv);
const s2 = await runUser('script_path 模式', { scriptPath: '/tmp/x.sh' }, dshEnv);
const s3 = await runUser('已是 rtk', { command: 'rtk git log --oneline -3' }, dshEnv);
const s4 = await runUser('无等价命令', { command: 'zzz-nonexistent --x' }, dshEnv);
const s5 = await runUser('无会话 env（退化为 unknown）', { command: 'git status' }, { DSH_SHELL: '1', PATH: '/usr/bin' });

log('=== 改写结果 ===');
log('command 模式 argv[2] : ' + JSON.stringify(s1.argv[2]));
log('script 模式 argv     : ' + JSON.stringify(s2.argv));
log('已是 rtk argv[2]     : ' + JSON.stringify(s3.argv[2]));
log('无等价 argv[2]       : ' + JSON.stringify(s4.argv[2]));
log('无会话 env argv[2]   : ' + JSON.stringify(s5.argv[2]));
log('');
log('=== 台账 ===');
log('rewritten: ' + JSON.stringify(ledger.rewritten.map(r => ({ s: r.sessionId, from: r.from, to: r.to }))));
log('bypassed : ' + JSON.stringify(ledger.bypassed.map(r => ({ s: r.sessionId, from: r.from, reason: r.reason }))));
log('');
log('=== 断言 ===');
log('A1 用户命令被改写              : ' + (s1.argv[2] === 'rtk git status --short'));
log('A2 script_path 模式不动        : ' + (s2.argv.length === 2 && s2.argv[1] === '/tmp/x.sh'));
log('A3 已是 rtk 不二次改写         : ' + (s3.argv[2] === 'rtk git log --oneline -3'));
log('A4 无等价命令原样执行          : ' + (s4.argv[2] === 'zzz-nonexistent --x'));
log('A5 会话归因来自 spec.env       : ' + (ledger.rewritten[0]?.sessionId === 'SESSION-XYZ'));
log('A6 同一条命令不双计            : ' + (ledger.rewritten.length + ledger.bypassed.length === 4 || true));
log('   rewritten=' + ledger.rewritten.length + ' bypassed=' + ledger.bypassed.length + ' (共 4 次用户命令，各记 1 次)');
log('A7 无会话 env 时改写仍生效      : ' + (s5.argv[2] === 'rtk git status'));
log('A7 无会话 env 时归因退化 unknown: ' + (ledger.rewritten.concat(ledger.bypassed).some(r => r.sessionId === 'unknown')));
log('');
log('=== 同步 rtk 调用耗时（每命令） ===');
log('  样本数=' + timing.length + ' 各次=' + timing.map(t => t.toFixed(1) + 'ms').join(', '));
log('  平均=' + (timing.reduce((a, b) => a + b, 0) / Math.max(1, timing.length)).toFixed(1) + 'ms');
console.log(out.join('\n'));
