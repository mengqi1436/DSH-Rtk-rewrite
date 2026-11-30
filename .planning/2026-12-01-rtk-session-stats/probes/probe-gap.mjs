import * as L from 'file:///D:/Code/DSH-Rtk-rewrite/lib/session-stats.js';
const noSessions = { get: () => undefined };
const out = {};
// 600 条桶（明细裁到 500）：累计计数 vs 明细窗口
L.resetSessionStats();
for (let i = 0; i < 600; i += 1) L.recordBypass('BIG', { command: 'c' + i, tool: 'ops_bash' });
const s = L.sessionSnapshot(noSessions, 'BIG');
out.bigBucket = { commands: s.commands, entries: s.entries.length, unattributed: s.unattributed, globalUnattributed: L.globalUnattributed(noSessions) };
// unknown 桶在真实调用（client 传真实 sessionId）下是否可见
L.resetSessionStats();
L.recordBypass('', { command: 'no-sid', tool: 'ops_bash' });
const real = L.sessionSnapshot(noSessions, 'session-real');
out.unknownBucketInvisible = { realSessionCommands: real.commands, realSessionUnattributed: real.unattributed, unknownSelfCommands: L.sessionSnapshot(noSessions, 'unknown').commands };
console.log(JSON.stringify(out, null, 1));
