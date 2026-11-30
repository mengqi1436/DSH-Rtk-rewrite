import * as L from 'file:///D:/Code/DSH-Rtk-rewrite/lib/session-stats.js';

// 模拟真实 sessions 语义：get 只返回 live 会话（dsh-session/lib/index.js:2072）
function liveCtx(live) {
  return { get: (n) => n === 'sessions' ? { get: (id) => (live[id] ? { header: live[id] } : undefined) } : undefined };
}
const ROOT = 'session-root';
const CHILD = 'uuid-child';
const H = {
  [ROOT]: { id: ROOT, origin: 'main', delegationDepth: 0 },
  [CHILD]: { id: CHILD, origin: 'subagent', parentSession: ROOT, delegationDepth: 1 },
};

// 场景 A：子代理仍在运行（live）
L.resetSessionStats();
L.recordBypass(ROOT, { command: 'root-1', tool: 'ops_bash' });
L.recordBypass(CHILD, { command: 'child-1', tool: 'ops_bash' });
L.recordBypass(CHILD, { command: 'child-2', tool: 'ops_bash' });
const live = L.sessionSnapshot(liveCtx(H), ROOT);

// 场景 B：子代理跑完被 dispose（store.delete → get 返回 undefined）
const disposed = L.sessionSnapshot(liveCtx({ [ROOT]: H[ROOT] }), ROOT);

// 场景 C：连根会话都查不到（进程内但 sessions 服务不可用）
const blind = L.sessionSnapshot({ get: () => undefined }, ROOT);

console.log(JSON.stringify({
  A_child_live: { commands: live.commands, bypassed: live.bypassed, subagents: live.subagents, unattributed: live.unattributed, entries: live.entries.map(e => (e.subagent ? 'SUB:' : '') + e.from) },
  B_child_disposed: { commands: disposed.commands, bypassed: disposed.bypassed, subagents: disposed.subagents, unattributed: disposed.unattributed, entries: disposed.entries.map(e => (e.subagent ? 'SUB:' : '') + e.from) },
  C_sessions_unreadable: { commands: blind.commands, unattributed: blind.unattributed },
  globalUnattributed_when_disposed: L.globalUnattributed(liveCtx({ [ROOT]: H[ROOT] })),
  globalUnattributed_when_live: L.globalUnattributed(liveCtx(H)),
}, null, 1));
