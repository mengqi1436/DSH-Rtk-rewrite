/**
 * 探针 14：用 stdio.stdin 精确区分 ops_bash 与 ctx.shell（Bash 工具）。
 *
 * 依据：
 *   dsh-ops  execution.js:148  stdin: { data: '' }        （永远对象、空数据）
 *   bash-local index.ts:163    stdin: spec.stdin !== undefined ? { data } : 'ignore'  （无 stdin 时是字符串）
 *
 * 目的：让包装层只改 ops_bash，不去碰已被 RtkShellExecutor 改写过的 ctx.shell，
 * 从而避免「rtk 无等价」命令被二次 spawn（每次约 60ms）。
 */
import { startBashExecution } from 'file:///C:/Users/Sjc/.dsh/profiles/desktop/node_modules/dsh-ops/lib/shells/execution.js';

const out = [];
const log = (...a) => out.push(a.join(' '));
const captured = [];
const fake = { spawn(spec) { captured.push(spec); return { collected: { stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) }, stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } }, done: Promise.resolve({ exitCode: 0, signal: null }), terminate() {}, waitForExit: async () => true }; } };

async function opsSpec(spec) {
  captured.length = 0;
  const p = startBashExecution({ file: '/usr/bin/bash', source: 'niubash', subprocess: fake, env: { DSH_SHELL: '1', DSH_SESSION_ID: 'S1' } },
    { timeoutMs: 5000, graceMs: 500, workdir: '/tmp', ...spec }, {});
  await p.result();
  return captured[0];
}
// 复刻 bash-local/src/index.ts:159-173
const ENV_OVERRIDES = { NO_COLOR: '1', TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat', LC_MESSAGES: 'C' };
const dshEnv = { DSH_HOME: '/h', DSH_SHELL: '1', DSH_SESSION_ID: 'S1', DSH_PROFILE: 'desktop' };
const shellSpec = (cmd, stdin) => ({
  argv: ['bash', '-c', cmd], cwd: '/ws',
  stdio: { stdin: stdin !== undefined ? { data: stdin } : 'ignore', stdout: { maxBytes: 64000, spill: { maxBytes: 1 } }, stderr: { maxBytes: 64000, spill: { maxBytes: 1 } } },
  graceMs: 3000, env: { ...ENV_OVERRIDES, ...dshEnv },
});

const opsCmd = await opsSpec({ command: 'git status' });
const opsScript = await opsSpec({ scriptPath: '/tmp/a.sh' });
const shellNoStdin = shellSpec('rtk git status');
const shellWithStdin = shellSpec('cat', 'hello');

// ── 判据（最终版）──
function isOpsBashCommand(spec) {
  const a = spec.argv ?? [];
  const stdin = spec.stdio?.stdin;
  return a.length >= 3 && a[1] === '-c' && typeof a[2] === 'string' && a[2] !== ''
    && spec.env?.DSH_SHELL === '1'
    && spec.stdio?.stdout?.spill !== undefined
    && stdin !== null && typeof stdin === 'object' && stdin.data === '';   // ← dsh-ops 独有的空 stdin 对象
}
function isOpsBashScript(spec) {
  const a = spec.argv ?? [];
  return a.length === 2 && spec.env?.DSH_SHELL === '1'
    && spec.stdio?.stdout?.spill !== undefined
    && spec.stdio?.stdin?.data === '';
}

const cases = [
  ['ops_bash command', opsCmd, true],
  ['ops_bash script_path', opsScript, false],
  ['ctx.shell Bash（无 stdin）', shellNoStdin, false],
  ['ctx.shell Bash（带 stdin）', shellWithStdin, false],
];
log('场景                          | isOpsBashCommand | isOpsBashScript | 期望改写');
for (const [label, spec, want] of cases) {
  log('  ' + label.padEnd(28) + '| ' + String(isOpsBashCommand(spec)).padEnd(17) + '| ' + String(isOpsBashScript(spec)).padEnd(17) + '| ' + String(want));
}
log('');
const ok1 = isOpsBashCommand(opsCmd) === true;
const ok2 = isOpsBashCommand(shellNoStdin) === false && isOpsBashCommand(shellWithStdin) === false;
const ok3 = isOpsBashScript(opsScript) === true;
log('断言：ops_bash command 命中=' + ok1 + ' | ctx.shell 不命中=' + ok2 + ' | script_path 可单独识别=' + ok3);
console.log(out.join('\n'));
