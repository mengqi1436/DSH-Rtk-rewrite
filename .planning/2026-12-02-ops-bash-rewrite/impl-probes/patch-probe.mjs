import { patchSubprocessSpawn } from '../../../lib/spawn-rewrite.js';
import { resetSessionStats, sessionSnapshot } from '../../../lib/session-stats.js';

const R = [];
const check = (name, ok, detail) => R.push({ name, ok: !!ok, detail: detail || '' });

// 假原实现：记录调用并同步返回 handle（硬契约 1）
const calls = [];
let throwOnSpawn = false;
const makeService = () => ({
  spawn(spec) {
    calls.push(spec);
    if (throwOnSpawn) throw new Error('ENOENT-ish sync failure');
    return { done: Promise.resolve({ exitCode: 0, signal: null }), collected: {} };
  },
});

const service = makeService();
const logger = { log: () => {}, warn: () => {} };

// ---- 场景 1：用户命令被改写，同步返回 handle ----
resetSessionStats();
const undo = patchSubprocessSpawn(service, logger);
check('patch 后返回 disposer 函数', typeof undo === 'function');
const spec1 = {
  argv: ['C:/bash.exe', '-c', 'git status'],
  cwd: 'D:/x',
  stdio: { stdin: { data: '' }, stdout: { spill: { maxBytes: 1 } }, stderr: {} },
  graceMs: 3000,
  env: { DSH_SHELL: '1', DSH_SESSION_ID: 'sess-A' },
};
let handle;
let syncThrow = null;
try { handle = service.spawn(spec1); } catch (e) { syncThrow = e; }
check('spawn 同步返回 handle（不是 Promise）', handle && typeof handle.then !== 'function', JSON.stringify(!!syncThrow));
check('handle.done 是 Promise', handle?.done instanceof Promise);
check('原实现收到改写后的 argv', calls.at(-1)?.argv?.at(-1) === 'rtk git status', JSON.stringify(calls.at(-1)?.argv));
check('其余字段原样透传', calls.at(-1)?.cwd === 'D:/x' && calls.at(-1)?.env?.DSH_SHELL === '1');
check('改写记进 rewritten', sessionSnapshot({}, 'sess-A').rewritten === 1);

// ---- 场景 2：exit 1（无改写）→ 原样，且记 bypassed 由兜底侧判断（这里只验不记 rewritten）----
// 用 rtk 前缀命令触发 rewriteSync 的快路径 null
const before = sessionSnapshot({}, 'sess-A').rewritten;
service.spawn({ ...spec1, argv: ['C:/bash.exe', '-c', 'rtk git status'] });
check('rtk 前缀命令不改写（递归防护）', sessionSnapshot({}, 'sess-A').rewritten === before);

// ---- 场景 3：基础设施 spawn 不动 ----
const infra = { argv: ['node', 'worker.js'], cwd: 'D:/x', stdio: { stdin: { data: '' }, stdout: {} }, graceMs: 1000, env: {} };
service.spawn(infra);
check('基础设施 spawn argv 不变', calls.at(-1)?.argv?.join(' ') === 'node worker.js');

// ---- 场景 4：原实现同步 throw 原样透传（硬契约 2）----
throwOnSpawn = true;
let propagated = null;
try { service.spawn({ ...spec1, argv: ['C:/bash.exe', '-c', 'npm test'] }); } catch (e) { propagated = e; }
throwOnSpawn = false;
check('原实现同步 throw 原样透传', propagated?.message === 'ENOENT-ish sync failure', JSON.stringify(propagated?.message));

// ---- 场景 5：幂等 ----
const undo2 = patchSubprocessSpawn(service, logger);
check('重复 patch 是 no-op disposer', typeof undo2 === 'function');
calls.length = 0;
service.spawn({ ...spec1, argv: ['C:/bash.exe', '-c', 'git log'] });
check('重复 patch 后仍只包装一层（argv 仍被改写一次）', calls.at(-1)?.argv?.at(-1) === 'rtk git log', JSON.stringify(calls.at(-1)?.argv));

// ---- 场景 6：还原 ----
undo();
calls.length = 0;
service.spawn({ ...spec1, argv: ['C:/bash.exe', '-c', 'git diff'] });
check('还原后 argv 不再被改写', calls.at(-1)?.argv?.at(-1) === 'git diff', JSON.stringify(calls.at(-1)?.argv));

// ---- 场景 7：会话键缺失 → unknown 桶，改写照做 ----
resetSessionStats();
const undo3 = patchSubprocessSpawn(service, logger);
service.spawn({ ...spec1, env: { DSH_SHELL: '1' }, argv: ['C:/bash.exe', '-c', 'git status'] });
const unknownSnap = sessionSnapshot({}, 'unknown');
check('无会话键时改写照做并落 unknown 桶', unknownSnap.rewritten === 1);
undo3();

const pass = R.filter(r => r.ok).length;
console.log(R.map(r => (r.ok ? 'ok   ' : 'FAIL ') + r.name + (r.ok ? '' : '  ↳ ' + r.detail)).join('\n'));
console.log('══ ' + pass + '/' + R.length + ' ══');
process.exitCode = pass === R.length ? 0 : 1;