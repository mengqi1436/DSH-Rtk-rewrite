/**
 * 探针 3：用**真实的 dsh-ops startBashExecution**（不是复刻）跑一条命令，
 * 用一个假 subprocess 服务把真实 spec 录下来 —— 这是 Q3 判据的实测依据。
 *
 * 覆盖两种模式：
 *   - command 模式（argv = [file, '-c', command]）
 *   - script_path 模式（argv = [file, scriptPath]）
 * 并把真实 spec 的每个字段打印出来，用于比对「用户命令」与「基础设施 spawn」。
 */
import { startBashExecution } from 'file:///C:/Users/Sjc/.dsh/profiles/desktop/node_modules/dsh-ops/lib/shells/execution.js';

const out = [];
const log = (...a) => out.push(a.join(' '));

const captured = [];
const fakeSubprocess = {
  spawn(spec) {
    captured.push(spec);
    return {
      stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
      collected: {
        stdout: { readFrom: () => ({ text: 'hi\n', nextOffset: 3, lossy: false }) },
        stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
      done: Promise.resolve({ exitCode: 0, signal: null }),
      terminate() {},
      waitForExit: async () => true,
    };
  },
};

const file = '/usr/bin/bash';
const dshEnv = { DSH_SESSION_ID: 'SESSION-ABC', DSH_SHELL: '1', DSH_PROFILE: 'desktop', PATH: '/usr/bin' };

async function run(label, spec) {
  captured.length = 0;
  const proc = startBashExecution(
    { file, source: 'niubash', subprocess: fakeSubprocess, env: { ...dshEnv }, projectResult: undefined },
    { timeoutMs: 5000, graceMs: 500, workdir: '/tmp', ...spec },
    {},
  );
  await proc.result();
  const s = captured[0];
  log('--- ' + label + ' ---');
  log('  argv          : ' + JSON.stringify(s?.argv));
  log('  argv.length   : ' + (s?.argv?.length ?? 'n/a'));
  log('  argv[1]       : ' + JSON.stringify(s?.argv?.[1]));
  log('  cwd           : ' + JSON.stringify(s?.cwd));
  log('  stdio.stdin   : ' + JSON.stringify(s?.stdio?.stdin));
  log('  stdio.stdout  : ' + JSON.stringify(s?.stdio?.stdout));
  log('  stdio.stderr  : ' + JSON.stringify(s?.stdio?.stderr));
  log('  graceMs       : ' + s?.graceMs);
  log('  env keys      : ' + JSON.stringify(Object.keys(s?.env ?? {}).sort()));
  log('  env.DSH_SESSION_ID : ' + JSON.stringify(s?.env?.DSH_SESSION_ID));
  log('  has spill     : ' + (s?.stdio?.stdout?.spill !== undefined));
  return s;
}

const a = await run('command 模式', { command: 'git status --short' });
const b = await run('script_path 模式', { scriptPath: '/tmp/x.sh' });

log('');
log('=== 判据归纳（用户命令 vs 基础设施） ===');
log('command 模式 : argv.length=' + a.argv.length + ' argv[1]=' + JSON.stringify(a.argv[1]) + ' spill=' + (a.stdio.stdout.spill !== undefined) + ' env.DSH_SESSION_ID=' + JSON.stringify(a.env.DSH_SESSION_ID));
log('script 模式  : argv.length=' + b.argv.length + ' argv[1]=' + JSON.stringify(b.argv[1]) + ' spill=' + (b.stdio.stdout.spill !== undefined) + ' env.DSH_SESSION_ID=' + JSON.stringify(b.env.DSH_SESSION_ID));
console.log(out.join('\n'));
