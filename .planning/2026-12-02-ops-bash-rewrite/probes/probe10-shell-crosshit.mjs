/**
 * 探针 10：判据会不会**误伤 ctx.shell**（官方 Bash / pwsh 工具）？
 *
 * ctx.shell 的 bash-local 也带 DSH_SESSION_ID + spill（bash-local/src/index.ts:159-173,
 * tool-bash/src/index.ts:490），所以判据会命中它 —— 而那条路径已经被
 * index.js 的 RtkShellExecutor 改写过了。验证 isRtkInvocation 能否去重。
 */
const out = [];
const log = (...a) => out.push(a.join(' '));

// 复刻 bash-local 的 spawnSpec 形状（src/index.ts:159-173）
const ENV_OVERRIDES = { NO_COLOR: '1', TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat', LC_MESSAGES: 'C' };
const dshEnv = { DSH_HOME: '/h', DSH_SHELL: '1', DSH_SESSION_ID: 'S-1', DSH_PROFILE: 'desktop' };
function shellSpec(command) {
  return {
    argv: ['bash', '-c', command],
    cwd: '/ws',
    stdio: { stdin: 'ignore', stdout: { maxBytes: 64000, spill: { maxBytes: 67108864 } }, stderr: { maxBytes: 64000, spill: { maxBytes: 67108864 } } },
    graceMs: 3000,
    signal: undefined,
    env: { ...ENV_OVERRIDES, ...dshEnv },
  };
}
function opsSpec(command) {
  return {
    argv: ['C:/Users/Sjc/.dsh/dsh-ops/shells/niubash-prepared/x/winuxcmd/usr/bin/bash.exe', '-c', command],
    cwd: '/ws',
    stdio: { stdin: { data: '' }, stdout: { maxBytes: 64000, spill: { maxBytes: 67108864 } }, stderr: { maxBytes: 64000, spill: { maxBytes: 67108864 } } },
    graceMs: 500,
    signal: undefined,
    env: { NO_COLOR: '1', TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat', LC_MESSAGES: 'C', DSH_HOME: '/h', DSH_SHELL: '1', DSH_SESSION_ID: 'S-1', DSH_PROFILE: 'desktop', PATH: '/usr/bin' },
  };
}

const looksLikeUserShell = (s) => typeof s.env?.DSH_SESSION_ID === 'string' && s.env.DSH_SESSION_ID !== ''
  && s.env?.DSH_SHELL === '1' && s.stdio?.stdout?.spill !== undefined && s.argv?.length >= 3 && s.argv[1] === '-c';

// 复用仓库现成的 isRtkInvocation
const { isRtkInvocation } = await import('file:///D:/Code/DSH-Rtk-rewrite/index.js');

const cases = [
  ['ops_bash 原始命令', opsSpec('git status --short')],
  ['ops_bash 已含 rtk', opsSpec('rtk git status')],
  ['ctx.shell 改写后（已被 index.js 改成 rtk 前缀）', shellSpec('rtk git status')],
  ['ctx.shell 未被改写（rtk 无等价，原样下发）', shellSpec('some-unknown-cmd --x')],
  ['ctx.shell 混合命令', shellSpec('ls -la && rtk git status')],
];

log('判据命中 | isRtkInvocation | 是否改写 | 场景');
for (const [label, spec] of cases) {
  const hit = looksLikeUserShell(spec);
  const already = isRtkInvocation(spec.argv[2]);
  const willRewrite = hit && !already;
  log('  ' + String(hit).padEnd(6) + ' | ' + String(already).padEnd(15) + ' | ' + String(willRewrite).padEnd(8) + ' | ' + label);
}
log('');
log('结论：ctx.shell 改写后的命令以 rtk 开头，isRtkInvocation 命中 → 不会二次改写；');
log('      ctx.shell 未改写（rtk 无等价）的命令会被包装层再问一次 rtk，多一次 spawn，');
log('      但 rtk 仍返回 exit 1/无改写 → 命令不变，结果等价（仅开销）。');
console.log(out.join('\n'));
