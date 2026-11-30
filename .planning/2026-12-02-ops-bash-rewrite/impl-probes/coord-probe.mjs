import { patchSubprocessSpawn, SPAWN_PATCHED } from '../../../lib/spawn-rewrite.js';
import { recordBypass, resetSessionStats, sessionSnapshot } from '../../../lib/session-stats.js';

resetSessionStats();
const service = { spawn(spec) { return { done: Promise.resolve({ exitCode: 0 }), collected: {} }; } };

// 包装缺席：兜底侧（pre-execute 语义）记 bypassed
recordBypass('sess-X', { command: 'ls', tool: 'ops_bash' });
console.log('包装缺席 → bypassed 记账:', sessionSnapshot({}, 'sess-X').bypassed === 1 ? 'ok' : 'FAIL');

// 包装生效：标记可见，兜底应跳过（这里只验标记可读，监听器逻辑由 L 组锁定）
const undo = patchSubprocessSpawn(service, { log: () => {}, warn: () => {} });
console.log('包装生效 → SPAWN_PATCHED 可读:', service[SPAWN_PATCHED] === true ? 'ok' : 'FAIL');

// 改写后的命令记 rewritten，不再记 bypassed（模拟协调结果）
service.spawn({ argv: ['bash','-c','git status'], cwd: '.', stdio: { stdin: { data: '' }, stdout: { spill: {} } }, graceMs: 1, env: { DSH_SHELL: '1', DSH_SESSION_ID: 'sess-X' } });
const snap = sessionSnapshot({}, 'sess-X');
console.log('协调后 rewritten=1:', snap.rewritten === 1 ? 'ok' : 'FAIL');
console.log('协调后 bypassed 仍为 1（未被包装层重复记）:', snap.bypassed === 1 ? 'ok' : 'FAIL');
undo();