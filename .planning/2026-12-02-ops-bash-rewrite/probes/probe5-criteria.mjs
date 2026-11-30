/**
 * 探针 5：判据实测 —— 把「用户命令」与 dsh-ops 自己的 5 个基础设施 spawn 放在一起，
 * 用真实字段比对，验证判据能否 100% 区分。
 *
 * 用户命令来源：真 dsh-ops startBashExecution（command / script_path 两种）。
 * 基础设施来源：直接抄 execution/wsl-worker.js:94、kernel/result-storage.js:101、
 *   settings/runtime-host.js:13、execution/files.js:240、execution/jobs.js:151 的 spec 形状。
 */
import { startBashExecution } from 'file:///C:/Users/Sjc/.dsh/profiles/desktop/node_modules/dsh-ops/lib/shells/execution.js';

const out = [];
const log = (...a) => out.push(a.join(' '));

const captured = [];
const fake = {
  spawn(spec) {
    captured.push(spec);
    return { collected: { stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) }, stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
      done: Promise.resolve({ exitCode: 0, signal: null }), terminate() {}, waitForExit: async () => true };
  },
};
const dshEnv = { DSH_SESSION_ID: 'S-1', DSH_SHELL: '1', DSH_PROFILE: 'desktop' };

async function userCmd(label, spec) {
  captured.length = 0;
  const p = startBashExecution({ file: '/usr/bin/bash', source: 'niubash', subprocess: fake, env: { ...dshEnv } },
    { timeoutMs: 5000, graceMs: 500, workdir: '/tmp', ...spec }, {});
  await p.result();
  return { label, spec: captured[0] };
}

// —— 抄自源码的基础设施 spec ——
const infra = [
  { label: 'wsl-worker.js:94', spec: { argv: ['wsl.exe', '-d', 'Ubuntu', '-u', 'root', '--', '/bin/sh', '-c', 'script', 'dsh-ops', 'C:\\'],
      cwd: '/tmp', stdio: { stdin: { data: '' }, stdout: { maxBytes: 8192 }, stderr: { maxBytes: 4096 } }, graceMs: 1000, signal: undefined } },
  { label: 'result-storage.js:101', spec: { argv: ['/path/worker'], cwd: '/ws', stdio: { stdin: { data: '{"x":1}' }, stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } }, graceMs: 1000, signal: undefined } },
  { label: 'runtime-host.js:13', spec: { argv: ['/abs/tool.exe', '--flag'], cwd: '/pkgroot', stdio: { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' }, graceMs: 2000, signal: undefined, env: { DSH_HOME: '/h' } } },
  { label: 'files.js:240 (exchange)', spec: { argv: ['/path/worker'], cwd: '/ws', stdio: { stdin: { data: '{"e":1}' }, stdout: { maxBytes: 64000 }, stderr: { maxBytes: 16384 } }, graceMs: 1000, signal: undefined } },
  { label: 'jobs.js:151 (exchange)', spec: { argv: ['/path/worker'], cwd: '/ws', stdio: { stdin: { data: '{"e":2}' }, stdout: { maxBytes: 64000 }, stderr: { maxBytes: 16384 } }, graceMs: 1000, signal: undefined } },
];

// —— 判据函数（候选实现） ——
const CMD_TAIL = /^-(c|Command|command|lc)$/;
function classify(spec) {
  const a = spec.argv ?? [];
  const hasSession = typeof spec.env?.DSH_SESSION_ID === 'string' && spec.env.DSH_SESSION_ID !== '';
  const hasShellFlag = typeof spec.env?.DSH_SHELL === 'string';
  const dashC = a.length >= 3 && (a[1] === '-c' || a[1] === '-Command' || a[1] === '-command' || a[1] === '-lc');
  const scriptMode = a.length === 2 && !a[1].startsWith('-');
  const spill = spec.stdio?.stdout?.spill !== undefined && spec.stdio?.stderr?.spill !== undefined;
  return { hasSession, hasShellFlag, dashC, scriptMode, spill,
    verdict: hasSession && hasShellFlag && spill && (dashC || scriptMode) ? 'USER' : 'INFRA' };
}

const rows = [];
rows.push(await userCmd('user: command 模式', { command: 'git status' }));
rows.push(await userCmd('user: script_path 模式', { scriptPath: '/tmp/a.sh' }));
for (const i of infra) rows.push(i);

for (const r of rows) {
  const c = classify(r.spec);
  log(r.label.padEnd(30) + ' | ' + c.verdict.padEnd(5)
    + ' | DSH_SESSION_ID=' + String(c.hasSession).padEnd(5)
    + ' DSH_SHELL=' + String(c.hasShellFlag).padEnd(5)
    + ' dashC=' + String(c.dashC).padEnd(5)
    + ' script=' + String(c.scriptMode).padEnd(5)
    + ' spill=' + String(c.spill));
}
log('');
const userRows = rows.filter(r => r.label.startsWith('user:'));
const infraRows = rows.filter(r => !r.label.startsWith('user:'));
log('用户命令全部判为 USER   : ' + userRows.every(r => classify(r.spec).verdict === 'USER'));
log('基础设施全部判为 INFRA  : ' + infraRows.every(r => classify(r.spec).verdict === 'INFRA'));
console.log(out.join('\n'));
