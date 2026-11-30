import * as L from 'file:///D:/Code/DSH-Rtk-rewrite/lib/session-stats.js';
const noSessions = { get: () => undefined };
const sid = (id, h) => ({ get: (n) => n === 'sessions' ? { get: (x) => h[x] ? { header: h[x] } : undefined } : undefined });
const out = {};

// (a) unknown 桶 2 条 + 具名会话 2 条（sessions 可读）
L.resetSessionStats();
L.recordRewrite('', { from: 'u1', to: 'rtk u1' });
L.recordBypass(undefined, { command: 'u2', tool: 'ops_bash' });
L.recordRewrite('S-A', { from: 'a1', to: 'rtk a1' });
L.recordBypass('S-A', { command: 'a2', tool: 'ops_bash' });
const ctxA = sid('', { 'S-A': { id: 'S-A', origin: 'main', delegationDepth: 0 } });
const sA = L.sessionSnapshot(ctxA, 'S-A');
out.a = { commands: sA.commands, rewritten: sA.rewritten, bypassed: sA.bypassed, unattributed: sA.unattributed, entries: sA.entries.map(e => e.from) };

// (a2) unknown 桶自己查询
const sU = L.sessionSnapshot(noSessions, 'unknown');
out.a2 = { commands: sU.commands, unattributed: sU.unattributed, entries: sU.entries.map(e => e.from) };

// (b) sessions 完全不可读：R1/R2/R3 各 2 条
L.resetSessionStats();
for (const id of ['R1', 'R2', 'R3']) { L.recordBypass(id, { command: id + '-x', tool: 'ops_bash' }); L.recordBypass(id, { command: id + '-y', tool: 'ops_bash' }); }
const b1 = L.sessionSnapshot(noSessions, 'R1');
const b2 = L.sessionSnapshot(noSessions, 'R2');
out.b = { R1: { commands: b1.commands, unattributed: b1.unattributed, n: b1.entries.length }, R2: { commands: b2.commands, unattributed: b2.unattributed }, globalUnattributed: L.globalUnattributed(noSessions) };

// (b2) 上溯失败的具名桶不串进本会话，但仍进全局
L.resetSessionStats();
L.recordBypass('ROOT', { command: 'r1', tool: 'ops_bash' });
L.recordBypass('GHOST', { command: 'g1', tool: 'ops_bash' });
L.recordBypass('GHOST', { command: 'g2', tool: 'ops_bash' });
const ctxB2 = sid('', { ROOT: { id: 'ROOT', origin: 'main', delegationDepth: 0 } });
const r = L.sessionSnapshot(ctxB2, 'ROOT');
out.b2 = { commands: r.commands, unattributed: r.unattributed, entries: r.entries.map(e => e.from), global: L.globalUnattributed(ctxB2) };

// (c) 600 条的桶（明细裁到 500）：计数 vs 明细
L.resetSessionStats();
for (let i = 0; i < 600; i += 1) L.recordBypass('BIG', { command: 'c' + i, tool: 'ops_bash' });
const c = L.sessionSnapshot(noSessions, 'BIG');
out.c = { commands: c.commands, bypassed: c.bypassed, entryCount: c.entries.length, first: c.entries[0].from, last: c.entries[c.entries.length - 1].from, unattributed: c.unattributed };

// (c2) 子代理并入 + 上限
L.resetSessionStats();
const hdr = {
  'R': { id: 'R', origin: 'main', delegationDepth: 0 },
  'C': { id: 'C', origin: 'subagent', parentSession: 'R', delegationDepth: 1 },
};
const ctxC = sid('', hdr);
L.recordBypass('R', { command: 'root-1', tool: 'ops_bash' });
L.recordBypass('C', { command: 'child-1', tool: 'ops_bash' });
L.recordBypass('C', { command: 'child-2', tool: 'ops_bash' });
const cs = L.sessionSnapshot(ctxC, 'R');
out.c2 = { commands: cs.commands, subagents: cs.subagents, subEntries: cs.entries.filter(e => e.subagent).map(e => e.sessionId + ':' + e.from) };

// (d) 口径自洽：session <= project <= total 的结构约束（session 无 saved 字段）
out.d = { hasSaved: Object.prototype.hasOwnProperty.call(cs, 'saved'), keys: Object.keys(cs).sort() };
console.log(JSON.stringify(out, null, 1));
