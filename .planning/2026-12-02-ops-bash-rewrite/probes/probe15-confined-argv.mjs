/**
 * 探针 15：**判据的最大陷阱** —— confinement 会前置包装 argv。
 *
 * 依据：
 *   dsh-ops shells/session-execution.js:47-57  policy.mode !== 'danger-full-access' 时
 *     confinement = await sandbox.confine(argv, ...)  →  return confinement.argv
 *   sandbox-local src/index.ts:325-350         confine 返回 [...runnerArgv, '--', ...argv]
 *
 * 所以 workspace-write 模式下，spawn 看到的 argv 是
 *   ['bwrap', ...profile, '--', <bash>, '-c', <command>]
 * argv[1] 不再是 '-c'。判据必须**从尾部**看。
 *
 * 本探针用真 dsh-ops startBashExecution + 一个模拟 confine 的 prepareArgv，
 * 复刻这条真实路径。
 */
import { startBashExecution } from 'file:///C:/Users/Sjc/.dsh/profiles/desktop/node_modules/dsh-ops/lib/shells/execution.js';

const out = [];
const log = (...a) => out.push(a.join(' '));
const captured = [];
const fake = { spawn(spec) { captured.push(spec); return { collected: { stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) }, stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } }, done: Promise.resolve({ exitCode: 0, signal: null }), terminate() {}, waitForExit: async () => true }; } };

// 复刻 sandbox-local 的 confine 输出形状
const bwrapConfine = (argv) => [...['bwrap', '--ro-bind', '/usr', '/usr', '--bind', '/ws', '/ws', '--unshare-net'], '--', ...argv];

async function run(spec, withConfine) {
  captured.length = 0;
  const prepareArgv = withConfine ? async (argv) => { argv[0] = '/msys/bash.exe'; return bwrapConfine(argv); } : undefined;
  const p = startBashExecution({ file: '/usr/bin/bash', source: 'niubash', subprocess: fake, prepareArgv, env: { DSH_SHELL: '1', DSH_SESSION_ID: 'S1' } },
    { timeoutMs: 5000, graceMs: 500, workdir: '/ws', ...spec }, {});
  await p.result();
  return captured[0];
}

const plain = await run({ command: 'git status' }, false);
const confined = await run({ command: 'git status' }, true);
const confinedScript = await run({ scriptPath: '/tmp/a.sh' }, true);

log('=== 未 confine（danger-full-access）===');
log('  argv = ' + JSON.stringify(plain.argv));
log('  argv[1] === "-c"     : ' + (plain.argv[1] === '-c'));
log('  argv.at(-2) === "-c" : ' + (plain.argv.at(-2) === '-c'));
log('');
log('=== confine 后（workspace-write，真路径）===');
log('  argv = ' + JSON.stringify(confined.argv));
log('  argv[1] === "-c"     : ' + (confined.argv[1] === '-c') + '   ← 朴素判据在这里失效');
log('  argv.at(-2) === "-c" : ' + (confined.argv.at(-2) === '-c') + '   ← 尾部判据仍成立');
log('  argv.at(-1)          : ' + JSON.stringify(confined.argv.at(-1)));
log('  env.DSH_SHELL        : ' + JSON.stringify(confined.env?.DSH_SHELL) + '（不受 confine 影响）');
log('  stdio.stdin          : ' + JSON.stringify(confined.stdio?.stdin) + '（不受 confine 影响）');
log('');
log('=== confine 后的 script_path 模式 ===');
log('  argv = ' + JSON.stringify(confinedScript.argv));
log('  argv.at(-2) === "-c" : ' + (confinedScript.argv.at(-2) === '-c') + '（false → 不是 command 模式，不改写）');

// ── 判据（最终版，抗 confine）──
function isOpsBashCommand(spec) {
  const a = spec.argv ?? [];
  const stdin = spec.stdio?.stdin;
  return a.length >= 3
    && a.at(-2) === '-c'
    && typeof a.at(-1) === 'string' && a.at(-1) !== ''
    && spec.env?.DSH_SHELL === '1'
    && spec.stdio?.stdout?.spill !== undefined
    && stdin !== null && typeof stdin === 'object' && stdin.data === '';
}
log('');
log('断言：');
log('  未 confine 命中        : ' + isOpsBashCommand(plain));
log('  confine 后仍命中       : ' + isOpsBashCommand(confined));
log('  confine 后 script 不命中: ' + !isOpsBashCommand(confinedScript));
log('  回填位置应为 argv.length-1（不是固定的 2）: ' + (confined.argv.length - 1) + ' vs 朴素写死的 2');
console.log(out.join('\n'));
